import { createHmac, timingSafeEqual } from 'node:crypto';

// Signing prevents the local media relay from becoming an arbitrary open proxy.
export function createMediaRelay(secret) {
  function allowed(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
      return (
        ((url.hostname === 'libria.fun' || url.hostname.endsWith('.libria.fun')) && url.pathname.startsWith('/videos/')) ||
        (['cdn.anilibria.top', 'cdn.aniliberty.top'].includes(url.hostname) && url.pathname.startsWith('/storage/'))
      );
    } catch { return false; }
  }

  function sign(payload) {
    return createHmac('sha256', secret).update(payload).digest('base64url').slice(0, 24);
  }

  function wrap(value) {
    if (!allowed(value)) return null;
    const payload = Buffer.from(value).toString('base64url');
    return `/media/${payload}.${sign(payload)}`;
  }

  function unwrap(token) {
    if (token.length > 5000) return null;
    const separator = token.lastIndexOf('.');
    if (separator < 1) return null;
    const payload = token.slice(0, separator);
    const signature = Buffer.from(token.slice(separator + 1));
    const expected = Buffer.from(sign(payload));
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
    const value = Buffer.from(payload, 'base64url').toString('utf8');
    return allowed(value) ? value : null;
  }

  function rewritePlaylist(text, base) {
    const replace = value => {
      const result = wrap(new URL(value, base).href);
      if (!result) throw new Error('Недопустимый адрес в плейлисте источника.');
      return result;
    };
    if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('Источник не вернул видеоплейлист.');
    return text.split(/\r?\n/).map(line => {
      if (!line.trim()) return line;
      if (line.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_, value) => `URI="${replace(value)}"`);
      return replace(line.trim());
    }).join('\n');
  }

  async function fetchUpstream(value, options = {}, fetcher = fetch) {
    let current = value;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      if (!allowed(current)) throw new Error('Недопустимое перенаправление видеосервера.');
      const response = await fetcher(current, { ...options, redirect: 'manual' });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('Видеосервер не указал адрес перенаправления.');
      current = new URL(location, current).href;
    }
    throw new Error('Слишком много перенаправлений видеосервера.');
  }

  return { allowed, wrap, unwrap, rewritePlaylist, fetchUpstream };
}
