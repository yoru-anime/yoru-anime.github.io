import { cached, SourceError, mapLimit } from './source.mjs';
import { createMediaRelay, MEDIA_USER_AGENT } from './media.mjs';
import { readTextLimited, ResponseTooLargeError } from './response-body.mjs';
import { upstreamRequests } from './admission.mjs';

export const VOICES = Object.freeze({ anilibria: 'AniLibria', studioband: 'Студийная Банда', dreamcast: 'Dream Cast', anidub: 'AniDUB' });
const DREAM = 'https://dreamerscast.com';
const ANIDUB = 'https://www.anidub.com';
const BAND = 'https://www.studiobandme.ru';
const KODIK = 'https://kodikplayer.com';
const PLAYER = 'https://player.ladonyvesna2005.info';
const media = createMediaRelay('validation-only');
const pageHosts = new Set([new URL(DREAM).hostname, 'play.dreamerscast.com', new URL(ANIDUB).hostname, 'anidub.com', new URL(BAND).hostname, new URL(KODIK).hostname, new URL(PLAYER).hostname]);
const VOICE_CACHE_TTL = 30 * 60_000;

function saveCookies(jar, response) {
  if (!jar) return;
  const values = response.headers.getSetCookie?.() || [];
  for (const value of values) {
    const pair = value.split(';', 1)[0];
    const separator = pair.indexOf('=');
    if (separator < 1) continue;
    const name = pair.slice(0, separator).trim();
    const cookie = pair.slice(separator + 1).trim();
    if (cookie) jar.set(name, cookie); else jar.delete(name);
  }
}

function cookieHeader(jar) {
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}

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
  const { cookieJar, ...fetchOptions } = options;
  let current = new URL(url);
  // Public search links omit www, although that host does not always serve TLS.
  if (current.hostname === 'anidub.com') current.hostname = 'www.anidub.com';
  for (let redirect = 0; redirect < 4; redirect++) {
    if (current.protocol !== 'https:' || current.port || current.username || current.password || !pageHosts.has(current.hostname)) throw new SourceError('Недопустимая страница озвучки.', 400);
    let result;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const headers = { 'User-Agent': MEDIA_USER_AGENT, Accept: 'text/html,application/vnd.apple.mpegurl,application/json', ...(current.origin === KODIK ? {} : { Referer: `${current.origin}/` }), ...fetchOptions.headers };
        if (cookieJar?.size && !('Cookie' in headers) && !('cookie' in headers)) headers.Cookie = cookieHeader(cookieJar);
        result = await upstreamRequests.run(async () => {
          const response = await fetch(current, { ...fetchOptions, redirect: 'manual', signal: fetchOptions.signal ? AbortSignal.any([fetchOptions.signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000), headers });
          saveCookies(cookieJar, response);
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

export function parseKodikVariants(html) {
  return [...html.matchAll(/<option\b[^>]*\bdata-media-id[^>]*>/g)].map(m => attrs(m[0])).filter(v => /^\d+$/.test(v['data-media-id']) && /^[a-f0-9]{24,40}$/.test(v['data-media-hash']) && ['serial', 'video'].includes(v['data-media-type']));
}

export function parseKodikEpisodes(html) {
  const block = html.match(/class=["']serial-series-box["'][^>]*>[\s\S]*?<select>([\s\S]*?)<\/select>/)?.[1];
  if (!block) {
    const id = html.match(/vInfo\.id\s*=\s*'([^']+)'/)?.[1];
    const hash = html.match(/vInfo\.hash\s*=\s*'([^']+)'/)?.[1];
    return /^\d+$/.test(id || '') && /^[a-f0-9]{24,40}$/.test(hash || '') ? [{ number: 1, id, hash }] : [];
  }
  return byNumber([...block.matchAll(/<option\b[^>]*>/g)].map(m => {
    const a = attrs(m[0]); return { number: Number(a.value), id: a['data-id'], hash: a['data-hash'], otherVoice: a['data-other-translation'] === 'true' };
  }).filter(e => !e.otherVoice && /^\d+$/.test(e.id || '') && /^[a-f0-9]{24,40}$/.test(e.hash || '')).map(({ otherVoice, ...episode }) => episode));
}

export function decodeKodikSource(value) {
  let source = value;
  if (!source.includes('//')) source = Buffer.from(source.replace(/[a-zA-Z]/g, char => {
    const code = char.charCodeAt(0) + 18; return String.fromCharCode(code > (char <= 'Z' ? 90 : 122) ? code - 26 : code);
  }), 'base64').toString('utf8');
  source = source.startsWith('//') ? `https:${source}` : source;
  return media.allowed(source) ? source : null;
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

async function bandVoice(release, signal) {
  const search = release.name.replace(/\s*[:：].*$/, '').replace(/\s+\d+\s*$/, '');
  const html = await readPublic(`${BAND}/?${new URLSearchParams({ do: 'search', subaction: 'search', story: search })}`, { signal });
  const candidates = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*class="item-main__title[^\"]*"[^>]*>([\s\S]*?)<\/a>/g)]
    .map(m => ({ url: m[1], title: plain(m[2]) })).filter(c => c.title.includes(`(${release.year})`) && c.url.startsWith(`${BAND}/`)).slice(0, 4);
  const pages = await mapLimit(candidates, 2, async candidate => ({ ...candidate, html: await readPublic(candidate.url, { signal }).catch(() => '') }));
  for (const page of pages) {
    const animeId = Number(page.html.match(/data-title-id="(\d+)"/)?.[1]);
    if (!release.animeId || animeId !== release.animeId) continue;
    const embeds = [...page.html.matchAll(/(?:src|data-src)="((?:https?:)?\/\/kodikplayer\.com\/(?:serial|video)\/\d+\/[a-f0-9]+\/720p)[^"]*"/g)].map(m => m[1].replace(/^\/\//, 'https://'));
    for (const embed of embeds.slice(0, 1)) {
      const variants = parseKodikVariants(await readPublic(embed, { signal }));
      const band = variants.find(v => v['data-translation-type'] === 'voice' && /^(?:Studio Band|Студийная Банда)$/i.test(v['data-title']));
      if (!band) continue;
      const playerUrl = `${KODIK}/${band['data-media-type']}/${band['data-media-id']}/${band['data-media-hash']}/720p`;
      const player = await readPublic(playerUrl, { signal });
      // Verify the selected player as well as the option that led to it.
      const label = player.match(/var translationTitle\s*=\s*"([^"]+)"/)?.[1];
      if (!/^(?:Studio Band|Студийная Банда)$/i.test(label || '')) continue;
      const episodes = parseKodikEpisodes(player);
      if (episodes.length) return { provider: 'studioband', voice: VOICES.studioband, sourceUrl: playerUrl, episodes };
    }
  }
  return null;
}

const loaders = { studioband: bandVoice, dreamcast: dreamVoice, anidub: anidubVoice };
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
  } else {
    const url = new URL(voice.sourceUrl); url.searchParams.set('episode', String(episodeNumber));
    for (let attempt = 0; attempt < 2; attempt++) {
      // Media parameters and cookies are one session. Refresh both when an edge
      // temporarily answers with an empty page instead of the expected JSON.
      const cookieJar = new Map();
      const html = await readPublic(url, { cookieJar, signal });
      const label = html.match(/var translationTitle\s*=\s*"([^"]+)"/)?.[1];
      if (!/^(?:Studio Band|Студийная Банда)$/i.test(label || '')) throw new SourceError('Источник вернул другую озвучку. Попробуй позже.');
      const raw = html.match(/var urlParams\s*=\s*'([^']+)';/)?.[1];
      let params; try { params = JSON.parse(raw); } catch { throw new SourceError('Не удалось прочитать параметры видеоплеера.'); }
      if (!params || typeof params !== 'object' || Array.isArray(params)) throw new SourceError('Не удалось прочитать параметры видеоплеера.');
      for (const key of ['type', 'hash', 'id']) params[key] = html.match(new RegExp(`vInfo\\.${key}\\s*=\\s*'([^']+)'`))?.[1];
      if (params.id !== episode.id || params.hash !== episode.hash) throw new SourceError('Источник вернул другую серию. Обнови список озвучек.');
      params.bad_user = 'false';
      params.cdn_is_working = 'true';
      const response = await readPublic(`${KODIK}/ftor`, { method: 'POST', body: new URLSearchParams(params), headers: { Referer: url.href, Origin: KODIK, 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' }, cookieJar, signal });
      let data;
      try { data = JSON.parse(response); } catch {
        if (attempt === 0) continue;
        throw new SourceError('Видеосервер Студийной Банды временно не выдал ссылку на серию. Повтори попытку или выбери другую озвучку.');
      }
      sources = Object.fromEntries(Object.entries(data?.links || {}).filter(([quality]) => /^(?:360|480|720|1080)$/.test(quality)).map(([quality, links]) => [quality, Array.isArray(links) ? links.map(link => decodeKodikSource(String(link?.src || ''))).find(Boolean) : null]).filter(([, value]) => value));
      if (Object.keys(sources).length) break;
    }
  }
  if (!Object.keys(sources).length) throw new SourceError('Для этой серии пока нет доступного видео.');
  return { provider, voice: VOICES[provider], sourceUrl: voice.sourceUrl, number: episodeNumber, sources };
}
