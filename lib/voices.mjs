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
export const releaseType = value => /фильм|movie/i.test(value || '') ? 'Фильм' : /ova/i.test(value || '') ? 'OVA' : /ona/i.test(value || '') ? 'ONA' : 'ТВ';
export const releaseSeason = item => Number(item.season) || Number(`${item.english || ''} ${item.name || ''}`.match(/(?:season\s*|сезон\s*)(\d+)|(\d+)(?:nd|rd|th)?\s+(?:season|сезон)/i)?.slice(1).find(Boolean)) || Number(item.english?.match(/\s([2-9]\d?)$/)?.[1]) || 1;
export function sameRelease(left, right) {
  if (!left.year || left.year !== right.year || left.animeId && right.animeId && left.animeId !== right.animeId || releaseSeason(left) !== releaseSeason(right)) return false;
  if (left.type && right.type && releaseType(left.type) !== releaseType(right.type)) return false;
  const keys = [left.english, left.name].filter(Boolean).map(titleKey);
  return [right.english, right.name].filter(Boolean).some(title => keys.includes(titleKey(title)));
}
const attrs = value => Object.fromEntries([...value.matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g)].map(m => [m[1], decodeHTML(m[2])]));
export function aniDubIdentity(html) {
  const header = html.match(/<div\b[^>]*class="fright\b[^"]*"[^>]*>([\s\S]*?)(?=<div\b[^>]*class="fmeta\b)/i)?.[1] || '';
  const metaTitle = [...html.matchAll(/<meta\b[^>]*>/gi)].map(m => attrs(m[0])).find(a => a.property === 'og:title')?.content || '';
  const heading = plain(header.match(/<h[12]\b[^>]*>([\s\S]*?)<\/h[12]>/i)?.[1] || metaTitle.split(' » ')[0]);
  const [name, translated = ''] = heading.replace(/\s*\[\d+\s*из\s*[^\]]+\]/gi, '').split(/\s+\/\s+/);
  const english = translated || plain(header.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1]);
  const subheading = plain(header.match(/<h4\b[^>]*>([\s\S]*?)<\/h4>/i)?.[1]);
  const season = releaseSeason({ name: `${name} ${subheading}`, english });
  const metadata = html.match(/class="fmeta[^"]*">([\s\S]*?)<\/div>/i)?.[1] || '';
  return { name: name?.trim(), english, season, year: Number((metadata || html).match(/xfsearch\/year\/(\d{4})/)?.[1]) || 0,
    type: releaseType(plain(metadata)), total: Number(`${subheading} ${heading}`.match(/(?:серии\s+|\[)?\d+\s+из\s+(\d+)/i)?.[1]) || 0 };
}
const number = value => /^\d+(?:\.\d+)?$/.test(String(value)) && Number(value) > 0 && Number(value) <= 5000 ? Number(value) : null;
const byNumber = episodes => [...new Map(episodes.filter(e => number(e.number)).map(e => [e.number, e])).values()].sort((a, b) => a.number - b.number);

export async function readPublic(url, options = {}) {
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
    const heading = plain(html.match(/<div class="postItem">\s*<h3>([\s\S]*?)<\/h3>/)?.[1]).split(/\s+\/\s+/);
    const type = plain(html.match(/<span>Тип:<\/span>([\s\S]*?)<\/div>/)?.[1]);
    if (!sameRelease(release, { name: heading[0], english: heading[1], year, type })) continue;
    const episodes = parseDreamEpisodes(html);
    if (episodes.length) return { provider: 'dreamcast', voice: VOICES.dreamcast, sourceUrl, age: plain(html.match(/class="rating-age"[^>]*>([^<]+)/)?.[1]), episodes };
  }
  return null;
}

async function anidubVoice(release, signal) {
  const search = release.english || release.name;
  const html = await readPublic(`${ANIDUB}/?${new URLSearchParams({ do: 'search', subaction: 'search', story: search })}`, { signal });
  const candidates = [...html.matchAll(/<a\s+class="th-in"\s+href="([^"]+)">([\s\S]*?)<\/a>\s*<\/div>/g)].map(m => {
    const title = plain(m[2].match(/class="th-title(?:\s[^"]*)?">([\s\S]*?)<\/div>/)?.[1]);
    const [name, english] = title.split(/\s+\/\s+/);
    return { url: m[1], name, english, type: releaseType(plain(m[2])), season: Number(plain(m[2]).match(/(\d+)\s+сезон/i)?.[1]) || undefined, year: Number(m[2].match(/xfsearch\/year\/(\d{4})/)?.[1]) };
  }).filter(c => sameRelease(release, c) && /^https:\/\/(?:www\.)?anidub\.com\/\d+[^?#]+\.html$/.test(c.url));
  for (const candidate of candidates.slice(0, 2)) {
    const page = await readPublic(candidate.url, { signal });
    const iframe = [...page.matchAll(/<iframe\b[^>]*>/g)].map(m => attrs(m[0]).src).find(url => url?.startsWith(`${PLAYER}/index.php?`));
    if (!iframe) continue;
    const episodes = parseAniDubEpisodes(await readPublic(iframe, { signal }));
        if (episodes.length) return { provider: 'anidub', voice: VOICES.anidub, sourceUrl: candidate.url, age: '', episodes };
  }
  return null;
}

async function nativeVoice(release, provider) {
  const { getRelease } = await import('./catalog.mjs');
  const verified = release.studioEpisodes ? release : await getRelease(release.alias);
  if (verified.restriction || verified.provider !== provider || !sameRelease(release, verified)) return null;
  return verified.studioEpisodes?.length ? { provider, voice: VOICES[provider], sourceUrl: verified.sourceUrl, age: verified.age || '', episodes: verified.studioEpisodes } : null;
}

async function libriaVoice(release) {
  const { getCatalog, getRelease } = await import('./source.mjs');
  if (!release.provider || release.provider === 'anilibria') {
    const verified = release.episodes ? release : await getRelease(release.alias);
    if (verified.restriction) return null;
    return { provider: 'anilibria', voice: VOICES.anilibria, sourceUrl: verified.sourceUrl, age: verified.age || '', episodes: verified.episodes.filter(e => Object.keys(e.sources || {}).length) };
  }
  const catalog = await getCatalog({ search: release.english || release.name, signal: AbortSignal.timeout(10_000) });
  const candidate = catalog.items.find(item => sameRelease(release, item));
  if (!candidate) return null;
  const verified = await getRelease(candidate.alias);
  if (verified.restriction) return null;
  return { provider: 'anilibria', voice: VOICES.anilibria, sourceUrl: verified.sourceUrl, age: verified.age || '', episodes: verified.episodes.filter(e => Object.keys(e.sources || {}).length) };
}

const loaders = { anilibria: libriaVoice, dreamcast: dreamVoice, anidub: anidubVoice };
export async function getVoice(release, provider) {
  if (!Object.hasOwn(loaders, provider)) throw new SourceError('Неизвестная студия озвучки.', 400);
  const key = `voice:v6:${release.alias}:${release.animeId}:${provider}`;
  // Missing releases are refreshed sooner than successful matches. The shared
  // cache still retains a previously matched studio during a network outage.
  const result = await cached(key, async () => ({ voice: await (provider === release.provider && provider !== 'anilibria' ? nativeVoice(release, provider) : loaders[provider](release, AbortSignal.timeout(22_000))) }), VOICE_CACHE_TTL, value => value.voice ? VOICE_CACHE_TTL : 2 * 60_000);
  return result.voice;
}

export async function getVoiceOptions(release, selectedProvider = null) {
  if (selectedProvider !== null && !Object.hasOwn(loaders, selectedProvider)) throw new SourceError('Неизвестная студия озвучки.', 400);
  const providers = selectedProvider ? [selectedProvider] : Object.keys(loaders);
  if (release.restriction) return { voices: [], unavailable: (selectedProvider ? [[selectedProvider, VOICES[selectedProvider]]] : Object.entries(VOICES)).map(([provider, voice]) => ({ provider, voice, reason: 'restricted' })) };
  const results = await Promise.allSettled(providers.map(provider => getVoice(release, provider)));
  const voices = [];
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
  else if (provider === 'anilibria') sources = episode.sources;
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
  return { provider, voice: VOICES[provider], sourceUrl: voice.sourceUrl, age: voice.age || '', number: episodeNumber, sources, opening: episode.opening || null, ending: episode.ending || null };
}
