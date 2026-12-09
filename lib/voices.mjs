import { cached, SourceError } from './source.mjs';
import { createMediaRelay, MEDIA_USER_AGENT } from './media.mjs';
import { readTextLimited, ResponseTooLargeError } from './response-body.mjs';
import { upstreamRequests } from './admission.mjs';

export const VOICES = Object.freeze({ anilibria: 'AniLibria', dreamcast: 'Dream Cast', anidub: 'AniDUB' });
const DREAM = 'https://dreamerscast.com';
const ANIDUB = 'https://www.anidub.com';
const PLAYER = 'https://player.ladonyvesna2005.info';
const media = createMediaRelay('validation-only');
const pageHosts = new Set([new URL(DREAM).hostname, 'play.dreamerscast.com', new URL(ANIDUB).hostname, 'anidub.com', new URL(PLAYER).hostname]);
const VOICE_CACHE_TTL = 30 * 60_000;

export function decodeHTML(value) {
  return String(value || '').replace(/&#(x[0-9a-f]+|\d+);/gi, (_, code) => {
    const n = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1), 16) : Number(code);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  }).replace(/&(?:amp|quot|apos|lt|gt|nbsp);/g, entity => ({ '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' })[entity]);
}

const plain = value => decodeHTML(String(value || '').replace(/<[^>]*>/g, '')).trim();
export const titleKey = value => plain(value).normalize('NFKC').toLowerCase().replace(/ё/g, 'е').replace(/\[[^\]]*\]/g, '').replace(/(?:\b(?:season|tv)\s*|сезон\s*)(\d+)/gi, '$1').replace(/[^\p{L}\p{N}]/gu, '');
const attrs = value => Object.fromEntries([...value.matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g)].map(m => [m[1], decodeHTML(m[2])]));
const number = value => /^\d+(?:\.\d+)?$/.test(String(value)) && Number(value) > 0 && Number(value) <= 5000 ? Number(value) : null;
const byNumber = episodes => [...new Map(episodes.filter(e => number(e.number)).map(e => [e.number, e])).values()].sort((a, b) => a.number - b.number);

async function readPublic(url, options = {}) {
  const fetchOptions = options;
  let current = new URL(url);
  // Public search links omit www, although that host does not always serve TLS.
  if (current.hostname === 'anidub.com') current.hostname = 'www.anidub.com';
  for (let redirect = 0; redirect < 4; redirect++) {
    if (current.protocol !== 'https:' || current.port || current.username || current.password || !pageHosts.has(current.hostname)) throw new SourceError('Недопустимая страница озвучки.', 400);
    let result;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const headers = { 'User-Agent': MEDIA_USER_AGENT, Accept: 'text/html,application/vnd.apple.mpegurl,application/json', Referer: `${current.origin}/`, ...fetchOptions.headers };
        result = await upstreamRequests.run(async () => {
          const response = await fetch(current, { ...fetchOptions, redirect: 'manual', signal: fetchOptions.signal ? AbortSignal.any([fetchOptions.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000), headers });
          if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get('location');
            await response.body?.cancel();
            return location ? { location } : { status: response.status };
          }
          if (!response.ok) {
            const status = response.status;
            const retryAfter = response.headers.get('retry-after');
            await response.body?.cancel();
            return { status, retryAfter, retryable: status === 429 || status >= 500 };
          }
          try { return { text: await readTextLimited(response, 4_000_000) }; }
          catch (error) { return { error }; }
        }, { signal: fetchOptions.signal });
      } catch (error) {
        if (fetchOptions.signal?.aborted) throw new SourceError('Источник озвучки сейчас не отвечает. Попробуй позже.', error.status || 502);
        if (attempt === 2 || (error.status && error.status < 500)) throw new SourceError('Источник озвучки сейчас не отвечает. Попробуй позже.', error.status || 502);
        await new Promise(resolve => setTimeout(resolve, 140 * (attempt + 1)));
        continue;
      }
      if (result.retryable && attempt < 2) {
        const retryAfter = result.retryAfter === null ? NaN : Number(result.retryAfter);
        const delay = Number.isFinite(retryAfter) && retryAfter >= 0 ? Math.min(800, retryAfter * 1000) : 140 * (attempt + 1);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      break;
    }
    if (result.location) {
      current = new URL(result.location, current); continue;
    }
    if (result.status) throw new SourceError('Источник озвучки временно недоступен.', result.status === 404 ? 404 : 502);
    if (result.error instanceof ResponseTooLargeError) throw new SourceError('Страница озвучки слишком большая.');
    if (result.error) throw new SourceError('Источник озвучки сейчас не отвечает. Попробуй позже.');
    return result.text;
  }
  throw new SourceError('Не удалось открыть страницу озвучки.');
}

export function parseMaster(text, base) {
  if (!text.trimStart().startsWith('#EXTM3U')) throw new SourceError('Источник не вернул видеоплейлист.');
  const sources = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const quality = lines[i].match(/^#EXT-X-STREAM-INF:.*RESOLUTION=\d+x(\d+)/)?.[1];
    if (!quality) continue;
    let next;
    for (let j = i + 1; j < lines.length && !lines[j].startsWith('#EXT-X-STREAM-INF:'); j++) {
      if (lines[j].trim() && !lines[j].startsWith('#')) { next = lines[j]; break; }
    }
    if (!next) continue;
    const url = new URL(next.trim(), base).href;
    if (media.allowed(url)) sources[quality] = url;
  }
  if (!Object.keys(sources).length) throw new SourceError('В плейлисте нет поддерживаемых видеодорожек.');
  return sources;
}

export function parseDreamEpisodes(html) {
  // The public release page offers this HLS list to VLC as well as its player.
  const encoded = html.match(/\blet\s+list\s*=\s*atob\(["']([A-Za-z0-9+/=]+)["']\)/)?.[1];
  if (!encoded) return [];
  return byNumber(Buffer.from(encoded, 'base64').toString('utf8').split('||||').map((url, index) => ({ number: index + 1, url })).filter(e => media.allowed(e.url)));
}

export function parseAniDubEpisodes(html) {
  const raw = html.match(/window\.PLAYER_CONTEXT\s*=\s*(\{[^\n]+\});/)?.[1];
  if (!raw) return [];
  let context;
  try { context = JSON.parse(raw); } catch { throw new SourceError('Не удалось прочитать серии AniDUB.'); }
  const asset = html.match(/"asset_name"\s*:\s*"([^"\n]+)"/)?.[1];
  if (!/(?:^|[._ -])AniDub(?:\.com)?(?:[._ -]|$)/i.test(asset || '')) return [];
  return byNumber((context.episodes || []).map(e => ({ number: Number(e.label?.match(/^(\d+(?:\.\d+)?)\s*(?:серия|эпизод)/i)?.[1]), link: e.link })).filter(e => /^\/s\d+\/[a-f0-9]{24,40}$/.test(e.link || '')));
}

async function dreamVoice(release, signal) {
  const index = await cached('voices:dream:sitemap:v1', async () => ({ urls: [...(await readPublic(`${DREAM}/sitemap/releases/1/sitemap.xml`, { signal })).matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => decodeHTML(m[1])) }), 12 * 60 * 60_000);
  const keys = [release.alias, release.english].filter(Boolean).map(titleKey);
  const candidates = index.urls.filter(url => keys.includes(titleKey(url.split('/').at(-1).replace(/^\d+-/, '')))).slice(0, 3);
  for (const sourceUrl of candidates) {
    const html = await readPublic(sourceUrl, { signal });
    const year = Number(html.match(/dateissue=(\d{4})/)?.[1]);
    if (release.year && year !== release.year) continue;
    const episodes = parseDreamEpisodes(html);
    if (episodes.length) return { provider: 'dreamcast', voice: VOICES.dreamcast, sourceUrl, episodes };
  }
  return null;
}

async function anidubVoice(release, signal) {
  const search = release.english || release.name;
  const html = await readPublic(`${ANIDUB}/?${new URLSearchParams({ do: 'search', subaction: 'search', story: search })}`, { signal });
  const keys = [release.english, release.name].filter(Boolean).map(titleKey);
  const candidates = [...html.matchAll(/<a\s+class="th-in"\s+href="([^"]+)">([\s\S]*?)<\/a>\s*<\/div>/g)].map(m => {
    const title = plain(m[2].match(/class="th-title">([\s\S]*?)<\/div>/)?.[1]);
    return { url: m[1], titles: title.split('/').map(titleKey), year: Number(m[2].match(/xfsearch\/year\/(\d{4})/)?.[1]) };
  }).filter(c => c.year === release.year && c.titles.some(title => keys.includes(title)) && /^https:\/\/(?:www\.)?anidub\.com\/\d+[^?#]+\.html$/.test(c.url));
  for (const candidate of candidates.slice(0, 2)) {
    const page = await readPublic(candidate.url, { signal });
    const iframe = [...page.matchAll(/<iframe\b[^>]*>/g)].map(m => attrs(m[0]).src).find(url => url?.startsWith(`${PLAYER}/index.php?`));
    if (!iframe) continue;
    const episodes = parseAniDubEpisodes(await readPublic(iframe, { signal }));
    if (episodes.length) return { provider: 'anidub', voice: VOICES.anidub, sourceUrl: candidate.url, episodes };
  }
  return null;
}

const loaders = { dreamcast: dreamVoice, anidub: anidubVoice };
export async function getVoice(release, provider) {
  if (!Object.hasOwn(loaders, provider)) throw new SourceError('Неизвестная студия озвучки.', 400);
  const key = `voice:v4:${release.alias}:${release.animeId}:${provider}`;
  // Missing releases are refreshed sooner than successful matches. The shared
  // cache still retains a previously matched studio during a network outage.
  const result = await cached(key, async () => ({ voice: await loaders[provider](release, AbortSignal.timeout(22_000)) }), VOICE_CACHE_TTL, value => value.voice ? VOICE_CACHE_TTL : 2 * 60_000);
  return result.voice;
}

export async function getVoiceOptions(release, selectedProvider = null) {
  if (selectedProvider !== null && !Object.hasOwn(loaders, selectedProvider)) throw new SourceError('Неизвестная студия озвучки.', 400);
  const providers = selectedProvider ? [selectedProvider] : Object.keys(loaders);
  if (release.restriction) return { voices: [], unavailable: (selectedProvider ? [[selectedProvider, VOICES[selectedProvider]]] : Object.entries(VOICES)).map(([provider, voice]) => ({ provider, voice, reason: 'restricted' })) };
  const results = await Promise.allSettled(providers.map(provider => getVoice(release, provider)));
  const voices = selectedProvider ? [] : [{ provider: 'anilibria', voice: VOICES.anilibria, sourceUrl: release.sourceUrl, episodes: release.episodes.filter(e => Object.keys(e.sources).length).map(e => e.number) }];
  const unavailable = [];
  results.forEach((result, index) => {
    const provider = providers[index];
    if (result.status === 'fulfilled' && result.value) voices.push({ ...result.value, episodes: result.value.episodes.map(e => e.number) });
    else unavailable.push({ provider, voice: VOICES[provider], reason: result.status === 'rejected' ? 'unreachable' : 'not-found' });
  });
  return { voices, unavailable };
}

export async function getVoiceEpisode(release, provider, episodeNumber) {
  if (release.restriction) throw new SourceError('Источник ограничил просмотр этого релиза.', 403);
  const voice = await getVoice(release, provider);
  const episode = voice?.episodes.find(e => e.number === episodeNumber);
  if (!episode) throw new SourceError('Эта серия пока не найдена в выбранной озвучке.', 404);
  let sources;
  const signal = AbortSignal.timeout(22_000);
  if (provider === 'dreamcast') sources = parseMaster(await readPublic(episode.url, { signal }), episode.url);
  else if (provider === 'anidub') {
    const url = `${PLAYER}/vid.php?${new URLSearchParams({ v: episode.link })}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      sources = parseMaster(await readPublic(url, { signal }), url);
      const source = sources[720] || Object.values(sources)[0];
      let playlist;
      try {
        // The provider rotates CDN hosts in vid.php. Only return a session whose
        // actual playlist answers, preserving its original signed host and path.
        playlist = await media.fetchUpstream(source, { signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) });
        if (!playlist.ok) throw new Error('Unavailable CDN');
        media.rewritePlaylist(await readTextLimited(playlist, 2_000_000), source);
        break;
      } catch {
        if (signal.aborted || attempt === 2) throw new SourceError('Видеосервер AniDUB сейчас не отвечает. Повтори попытку или выбери другую озвучку.');
      } finally {
        await playlist?.body?.cancel().catch(() => {});
        playlist?.releaseUpstream();
      }
    }
  }
  if (!Object.keys(sources).length) throw new SourceError('Для этой серии пока нет доступного видео.');
  return { provider, voice: VOICES[provider], sourceUrl: voice.sourceUrl, number: episodeNumber, sources };
}
