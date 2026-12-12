import { createHmac, timingSafeEqual } from 'node:crypto';
import { upstreamRequests } from './admission.mjs';

// AniDUB binds its signed playlist and segment URLs to the requesting user agent.
export const MEDIA_USER_AGENT = 'Mozilla/5.0 Yoru/2.0';

export function normalizeByteRange(value) {
  if (value === undefined || value === null || value === '') return '';
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(value));
  if (!match || (!match[1] && !match[2]) || match[1].length > 15 || match[2].length > 15) return null;
  const start = match[1] ? Number(match[1]) : null;
  const end = match[2] ? Number(match[2]) : null;
  if ((start !== null && !Number.isSafeInteger(start)) || (end !== null && !Number.isSafeInteger(end)) || (start !== null && end !== null && end < start) || (start === null && end === 0)) return null;
  return `bytes=${match[1]}-${match[2]}`;
}

// Signing prevents the local media relay from becoming an arbitrary open proxy.
export function createMediaRelay(secret) {
  function allowed(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
      return (
        (/^(?:cache|cache-[a-z0-9-]+|cache\d+(?:\.[a-z0-9-]+)?)\.libria\.fun$/.test(url.hostname) && url.pathname.startsWith('/videos/')) ||
        (['cdn.anilibria.top', 'cdn.aniliberty.top'].includes(url.hostname) && url.pathname.startsWith('/storage/')) ||
        (url.hostname === 'play.dreamerscast.com' && url.pathname.startsWith('/hls/')) ||
        (/^cdn\d+\.anivids\.link$/.test(url.hostname) && /^\/vod\d+\/s\d+\/[a-f0-9]{24,40}\//.test(url.pathname)) ||
        (url.hostname === 'player.ladonyvesna2005.info' && url.pathname === '/out.php' && /^\d+$/.test(url.searchParams.get('nimblesessionid') || ''))
      );
    } catch { return false; }
  }

  function sign(payload) {
    return createHmac('sha256', secret).update('yoru:media:v2:').update(payload).digest('base64url').slice(0, 24);
  }

  function wrap(value, { adult = false } = {}) {
    if (!allowed(value)) return null;
    const payload = Buffer.from(JSON.stringify({ url: value, adult: Boolean(adult) })).toString('base64url');
    return `/media/${payload}.${sign(payload)}`;
  }

  function read(token) {
    if (token.length > 5000) return null;
    const separator = token.lastIndexOf('.');
    if (separator < 1) return null;
    const payload = token.slice(0, separator);
    const signature = Buffer.from(token.slice(separator + 1));
    const expected = Buffer.from(sign(payload));
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
    let value;
    try { value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
    return value && typeof value.adult === 'boolean' && allowed(value.url) ? value : null;
  }

  const unwrap = token => read(token)?.url || null;

  function rewritePlaylist(text, base, maximumBytes = 2_000_000, { adult = false, ageToken = '' } = {}) {
    const replace = value => {
      const wrapped = wrap(new URL(value, base).href, { adult });
      const result = wrapped && `${wrapped}${adult && ageToken ? `?age=${encodeURIComponent(ageToken)}` : ''}`;
      if (!result) throw new Error('Недопустимый адрес в плейлисте источника.');
      return result;
    };
    if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Источник не вернул видеоплейлист.');
    const chunks = [];
    let chunk = '';
    let chunkBytes = 0;
    let outputBytes = 0;
    const append = value => {
      if (!value) return;
      const bytes = Buffer.byteLength(value);
      outputBytes += bytes;
      if (outputBytes > maximumBytes) throw new Error('Переписанный видеоплейлист слишком большой.');
      if (chunkBytes + bytes > 8192 && chunk) {
        chunks.push(chunk);
        chunk = '';
        chunkBytes = 0;
      }
      chunk += value;
      chunkBytes += bytes;
    };

    let offset = 0;
    while (offset < text.length) {
      const newline = text.indexOf('\n', offset);
      const hasNewline = newline !== -1;
      let line = text.slice(offset, hasNewline ? newline : text.length);
      offset = hasNewline ? newline + 1 : text.length;
      if (line.endsWith('\r')) line = line.slice(0, -1);

      if (line.startsWith('#')) {
        const uri = /URI="([^"]+)"/g;
        let cursor = 0;
        let match;
        while ((match = uri.exec(line))) {
          append(line.slice(cursor, match.index));
          append(`URI="${replace(match[1])}"`);
          cursor = uri.lastIndex;
        }
        append(line.slice(cursor));
      } else append(line.trim() ? replace(line.trim()) : line);
      if (hasNewline) append('\n');
    }
    chunks.push(chunk);
    return chunks.join('');
  }

  async function fetchUpstream(value, options = {}, fetcher = fetch) {
    const release = await upstreamRequests.acquire({ signal: options.signal });
    let transferred = false;
    let released = false;
    const releaseOnce = () => { if (!released) { released = true; release(); } };
    try {
      let current = value;
      for (let redirects = 0; redirects <= 5; redirects += 1) {
        if (!allowed(current)) throw new Error('Недопустимое перенаправление видеосервера.');
        const host = new URL(current).hostname;
        const referer = host.endsWith('.dreamerscast.com') ? 'https://dreamerscast.com/' : host.endsWith('.anivids.link') || host === 'player.ladonyvesna2005.info' ? 'https://player.ladonyvesna2005.info/' : 'https://www.aniliberty.top/';
        let response;
        for (let attempt = 0; attempt < 3; attempt++) {
          options.signal?.throwIfAborted();
          try {
            response = await fetcher(current, { ...options, headers: { ...options.headers, 'User-Agent': MEDIA_USER_AGENT, Referer: referer }, redirect: 'manual' });
          } catch (error) {
            if (options.signal?.aborted || attempt === 2) throw error;
            await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
            continue;
          }
          // Retry only before streaming any bytes to the viewer. Ranges and the
          // identity used to sign AniDUB media stay identical across attempts.
          if ((response.status === 429 || response.status >= 500) && attempt < 2) {
            const retryAfter = response.headers.get('retry-after');
            const seconds = retryAfter === null ? NaN : Number(retryAfter);
            const delay = Number.isFinite(seconds) && seconds >= 0 ? Math.min(800, seconds * 1000) : 150 * (attempt + 1);
            await response.body?.cancel();
            await new Promise(resolve => setTimeout(resolve, delay));
            continue;
          }
          break;
        }
        if (![301, 302, 303, 307, 308].includes(response.status)) {
          Object.defineProperty(response, 'releaseUpstream', { value: releaseOnce });
          transferred = true;
          return response;
        }
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location) throw new Error('Видеосервер не указал адрес перенаправления.');
        current = new URL(location, current).href;
      }
      throw new Error('Слишком много перенаправлений видеосервера.');
    } finally { if (!transferred) releaseOnce(); }
  }

  return { allowed, wrap, unwrap, read, rewritePlaylist, fetchUpstream };
}
