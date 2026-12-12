import { readFile } from 'node:fs/promises';
import { cached, getCatalog as libriaCatalog, getRelease as libriaRelease, mapLimit, normalizeSearch, SourceError } from './source.mjs';
import { aniDubIdentity, decodeHTML, parseAniDubEpisodes, parseDreamEpisodes, readPublic, titleKey, releaseType as typeKey, releaseSeason, sameRelease, VOICES } from './voices.mjs';
import { minimumAge } from './age-access.mjs';

const DREAM = 'https://dreamerscast.com';
const ANIDUB = 'https://www.anidub.com';
const PLAYER = 'https://player.ladonyvesna2005.info';
const PAGE_SIZE = 30;
const plain = value => decodeHTML(String(value || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const bounded = (value, max = 5000) => Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= max ? Math.trunc(Number(value)) : 0;
const attributes = tag => Object.fromEntries([...tag.matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g)].map(m => [m[1], decodeHTML(m[2])]));
const meta = (html, name) => [...html.matchAll(/<meta\b[^>]*>/gi)].map(m => attributes(m[0])).find(a => a.property === name || a.name === name)?.content || '';
const image = (value, base) => {
  try {
    const url = new URL(decodeHTML(value), base);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && /^(?:cache\.dreamerscast\.com|(?:www\.)?anidub\.com)$/.test(url.hostname) ? url.href : '';
  } catch { return ''; }
};
const titles = value => plain(value).replace(/\s*\[\d+\s*из\s*[^\]]+\]/gi, '').split(/\s+\/\s+/).map(s => s.trim());
let references;
async function genreName(id) {
  if (!id) return '';
  references ||= readFile(new URL('../data/home.json', import.meta.url), 'utf8').then(JSON.parse).then(data => data.references?.genres || []);
  return (await references).find(genre => String(genre.value) === String(id))?.title || '';
}

export function normalizeDream(item) {
  const id = bounded(item.id, 1_000_000);
  let url;
  try { url = new URL(String(item.url || '/'), DREAM); } catch { return null; }
  if (!id || url.origin !== DREAM || url.username || url.password || !new RegExp(`^/home/release/${id}-[a-z0-9-]+$`, 'i').test(url.pathname) || !item.russian) return null;
  return {
    id, alias: `dreamcast-${id}`, name: plain(item.russian), english: plain(item.original), animeId: null,
    year: bounded(item.dateissue, 2100), type: typeKey(item.type), genres: plain(item.genres).split(/,\s*/).filter(Boolean), age: plain(item.agelimit || item.ageLimit || item.ageRating || ''),
    rating: Math.min(10, (Number(String(item.rating || '').replace(',', '.')) || 0) * 2),
    description: plain(item.description), total: bounded(item.currentSeries || item.series), duration: bounded(item.duration, 500) || 24,
    ongoing: Boolean(item.series && item.currentSeries && item.series < item.currentSeries), inProduction: false,
    poster: image(item.image, DREAM), thumbnail: image(item.image, DREAM), sourceUrl: url.href,
    provider: 'dreamcast', voice: VOICES.dreamcast,
  };
}

async function dreamIndex(signal) {
  return cached('catalog:dream:index:v1', async () => {
    const load = async page => {
      const text = await readPublic(`${DREAM}/`, { method: 'POST', signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' }, body: new URLSearchParams({ pageNumber: String(page), pageSize: '100' }) });
      let data;
      try { data = JSON.parse(text); } catch { throw new SourceError('Не удалось прочитать каталог Dream Cast.'); }
      if (!Array.isArray(data.releases) || !Number.isFinite(data.count)) throw new SourceError('Dream Cast изменил каталог.');
      return data;
    };
    const first = await load(1);
    const pages = Math.ceil(first.count / (first.releases.length || 100));
    if (pages > 60) throw new SourceError('Каталог Dream Cast слишком большой.');
    const rest = await mapLimit(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2), 3, load);
    return { items: [...new Map([first, ...rest].flatMap(data => data.releases).map(normalizeDream).filter(Boolean).map(item => [item.alias, item])).values()] };
  }, 10 * 60_000);
}

async function dreamCatalog(options) {
  const index = await dreamIndex(options.signal);
  const search = titleKey(normalizeSearch(options.search));
  const genre = titleKey(await genreName(options.genre));
  let items = index.items.filter(item => (!search || [item.name, item.english].some(title => titleKey(title).includes(search))) && (!options.year || item.year === Number(options.year)) && (!genre || item.genres.some(name => titleKey(name) === genre)));
  const total = items.length;
  items = sortItems(items, options.sort);
  return { items: items.slice((options.page - 1) * PAGE_SIZE, options.page * PAGE_SIZE), total, page: options.page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), stale: index.stale, provider: 'dreamcast' };
}

export function parseAniDubCatalog(html, page = 1, search = false) {
  const content = html.includes('id="dle-content"') ? html.slice(html.indexOf('id="dle-content"')) : html.slice(html.indexOf('id="searchtable"') + 1);
  const items = [...content.matchAll(/<a\s+class="th-in"\s+href="([^"]+)">([\s\S]*?)<\/a>\s*<\/div>/g)].map(match => {
    let url;
    try { url = new URL(decodeHTML(match[1]), ANIDUB); } catch { return null; }
    const id = bounded(url.pathname.match(/^\/(\d+)-[^/]+\.html$/)?.[1], 1_000_000);
    const body = match[2];
    if (!id || url.username || url.password || !/^https:\/\/(?:www\.)?anidub\.com\//.test(url.href) || /Дорамы|Азиатские фильмы/.test(plain(body))) return null;
    const [name, english = ''] = titles(body.match(/class="th-title(?:\s[^"]*)?">([\s\S]*?)<\/div>/)?.[1]);
    if (!name) return null;
    const poster = image(body.match(/<img\b[^>]*\bsrc="([^"]+)"/)?.[1], ANIDUB);
    return { id, alias: `anidub-${id}`, name, english, animeId: null, year: bounded(body.match(/xfsearch\/year\/(\d{4})/)?.[1], 2100), type: typeKey(plain(body)),
      season: bounded(plain(body).match(/(\d+)\s+сезон/i)?.[1], 100), genres: [], age: '', rating: Number(body.match(/class="th-rating"[^>]*>([\d.]+)/)?.[1]) || 0,
      description: '', total: bounded(body.match(/class="th-lastser"[^>]*>\s*<span>\+?\s*(\d+)/)?.[1]), duration: 24, ongoing: /Ongoing/.test(body),
      poster, thumbnail: poster, sourceUrl: url.href, provider: 'anidub', voice: VOICES.anidub };
  }).filter(Boolean);
  const count = Number(plain(html).match(/найдено\s+(\d+)\s+ответ/iu)?.[1]);
  const last = Math.max(page, ...[...html.matchAll(/\/page\/(\d+)\//g)].map(m => Number(m[1])), ...[...html.matchAll(/list_submit\((\d+)\)/g)].map(m => Number(m[1])));
  const pageSize = 32;
  return { items: [...new Map(items.map(item => [item.alias, item])).values()], total: Number.isFinite(count) ? count : last * pageSize, pages: Number.isFinite(count) ? Math.max(1, Math.ceil(count / pageSize)) : last, page, totalApproximate: !Number.isFinite(count) };
}

async function anidubCatalog(options) {
  const search = normalizeSearch(options.search);
  const genre = await genreName(options.genre);
  const params = search ? new URLSearchParams({ do: 'search', subaction: 'search', story: search, search_start: String(options.page), result_from: String((options.page - 1) * 32 + 1) }) : null;
  const prefix = genre ? `/xfsearch/genre/${encodeURIComponent(genre.toLowerCase())}/` : options.year ? `/xfsearch/year/${options.year}/` : '/';
  const url = params ? `${ANIDUB}/?${params}` : `${ANIDUB}${prefix}${options.page > 1 ? `page/${options.page}/` : ''}`;
  return cached(`catalog:anidub:v1:${url}:${options.year}:${genre}`, async () => {
    const result = parseAniDubCatalog(await readPublic(url, { signal: options.signal }), options.page, Boolean(search));
    let items = result.items.filter(item => !options.year || item.year === Number(options.year));
    if (genre && search) {
      const releases = await mapLimit(items, 4, async item => {
        const html = await readPublic(item.sourceUrl, { signal: options.signal });
        return { ...item, genres: [...html.matchAll(/<a\b[^>]*href="[^\"]*\/xfsearch\/genre\/[^\"]*"[^>]*>([^<]+)<\/a>/g)].map(m => plain(m[1])) };
      });
      items = releases.filter(item => item.genres.some(value => titleKey(value) === titleKey(genre)));
    }
    return { ...result, items: sortItems(items, options.sort), totalApproximate: result.totalApproximate || Boolean(search && (genre || options.year)), provider: 'anidub' };
  }, 5 * 60_000);
}

function sortItems(items, sort) {
  return [...items].sort((a, b) => sort === 'RATING_DESC' ? b.rating - a.rating : sort === 'YEAR_DESC' ? b.year - a.year : sort === 'YEAR_ASC' ? a.year - b.year : 0);
}

export function mergeCatalogs(results, options = {}) {
  const items = [];
  for (const result of results) for (const item of result.items) {
    const season = releaseSeason(item);
    const existing = items.find(other => !other.catalogSources.some(source => source.provider === item.provider) && sameRelease(item, other));
    const source = { provider: item.provider || result.provider || 'anilibria', alias: item.alias };
    if (existing) {
      if (!existing.catalogSources.some(entry => entry.provider === source.provider)) existing.catalogSources.push(source);
      if ((minimumAge(item.age) ?? -1) > (minimumAge(existing.age) ?? -1)) existing.age = item.age;
    } else items.push({ ...item, season, catalogSources: [source] });
  }
  return sortItems(items, options.sort);
}

export async function getCatalog(options = {}, { loaders = { anilibria: libriaCatalog, dreamcast: dreamCatalog, anidub: anidubCatalog } } = {}) {
  if (options.provider && !Object.hasOwn(VOICES, options.provider)) throw new SourceError('Неизвестная студия озвучки.', 400);
  const page = Math.max(1, Math.min(200, Math.trunc(Number(options.page) || 1)));
  const normalized = { ...options, page, year: /^(19|20)\d{2}$/.test(String(options.year || '')) ? String(options.year) : '', signal: AbortSignal.timeout(12_000) };
  const providers = options.provider ? [options.provider] : Object.keys(VOICES);
  const settled = await Promise.allSettled(providers.map(provider => loaders[provider](normalized)));
  const sources = settled.map((result, i) => ({ provider: providers[i], voice: VOICES[providers[i]], status: result.status === 'rejected' ? 'unreachable' : result.value.stale ? 'stale' : 'available' }));
  const results = settled.filter(result => result.status === 'fulfilled').map(result => result.value);
  if (!results.length) throw new SourceError('Каталоги студий сейчас не отвечают. Попробуй ещё раз.');
  return { items: mergeCatalogs(results, normalized), total: results.reduce((sum, result) => sum + result.total, 0), page, pageSize: PAGE_SIZE,
    pages: Math.max(1, ...results.map(result => result.pages || Math.ceil(result.total / (result.pageSize || PAGE_SIZE)))),
    totalApproximate: providers.length > 1 || results.some(result => result.totalApproximate), stale: results.some(result => result.stale), sources, independent: true };
}

export async function getRelease(alias, { refresh = false } = {}) {
  const match = alias.match(/^(dreamcast|anidub)-([1-9]\d{0,6})$/);
  if (!match) return libriaRelease(alias, { refresh });
  const [, provider, id] = match;
  return cached(`release:studio:v2:${alias}${refresh ? ':refresh' : ''}`, async () => {
    const signal = AbortSignal.timeout(18_000);
    let item, html, studioEpisodes;
    if (provider === 'dreamcast') {
      const indexed = (await dreamIndex(signal)).items.find(entry => entry.alias === alias);
      item = indexed && { ...indexed };
      if (!item) throw new SourceError('Аниме не найдено в каталоге Dream Cast.', 404);
      html = await readPublic(item.sourceUrl, { signal });
      const heading = titles(html.match(/<div class="postItem">\s*<h3>([\s\S]*?)<\/h3>/)?.[1]);
      const year = Number(html.match(/dateissue=(\d{4})/)?.[1]);
      if (year !== item.year || !heading.some(title => [item.name, item.english].map(titleKey).includes(titleKey(title)))) throw new SourceError('Dream Cast вернул другой релиз.');
      studioEpisodes = parseDreamEpisodes(html);
      item.description = plain(html.match(/class="postDesc">([\s\S]*?)<\/div>/)?.[1]);
      item.age = plain(html.match(/class="rating-age"[^>]*>([^<]+)/)?.[1]);
      item.members = [...(html.match(/<span>Озвучивание:<\/span>([\s\S]*?)<\/div>/)?.[1] || '').matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map(m => plain(m[1]));
    } else {
      html = await readPublic(`${ANIDUB}/index.php?newsid=${id}`, { signal });
      const sourceUrl = meta(html, 'og:url');
      if (!new RegExp(`^https://(?:www\\.)?anidub\\.com/${id}-[^/?#]+\\.html$`).test(sourceUrl)) throw new SourceError('AniDUB вернул другой релиз.', 404);
      const { name, english, season, year, type, total } = aniDubIdentity(html);
      if (!name) throw new SourceError('Не удалось прочитать название AniDUB.');
      item = { id: Number(id), alias, name, english, season, animeId: null, year, type,
        genres: [...html.matchAll(/<a\b[^>]*href="[^\"]*\/xfsearch\/genre\/[^\"]*"[^>]*>([^<]+)<\/a>/g)].map(m => plain(m[1])),
        description: plain(html.match(/class="fdesc[^\"]*">([\s\S]*?)(?=<div class="frates|<div class="fplayer)/)?.[1] || meta(html, 'og:description')), age: plain(html.match(/(?:Возраст(?:ной рейтинг)?|Рейтинг MPAA)\s*:?\s*<\/[^>]+>\s*([^<]+)/i)?.[1] || html.match(/class="[^"]*(?:age-rating|rating-age)[^"]*"[^>]*>([^<]+)/i)?.[1]), duration: 24, rating: Number(html.match(/class="frate-votes3">([\d.]+)/)?.[1]) || 0,
        total: bounded(total), ongoing: /Аниме Ongoing/.test(html),
        poster: image(meta(html, 'og:image'), ANIDUB), thumbnail: image(meta(html, 'og:image'), ANIDUB), sourceUrl, provider, voice: VOICES[provider],
        members: [...(html.match(/<span>Озвучание\s*:<\/span>([\s\S]*?)<\/li>/)?.[1] || '').matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map(m => plain(m[1])) };
      const iframe = [...html.matchAll(/<iframe\b[^>]*>/g)].map(m => attributes(m[0]).src).find(url => url?.startsWith(`${PLAYER}/index.php?`));
      studioEpisodes = iframe ? parseAniDubEpisodes(await readPublic(iframe, { signal })) : [];
    }
    return { ...item, restriction: null, members: item.members || [], total: Math.max(item.total, studioEpisodes.at(-1)?.number || 0), studioEpisodes,
      episodes: studioEpisodes.map(episode => ({ number: episode.number, name: `Серия ${episode.number}`, duration: item.duration * 60, preview: '', sources: {}, available: true })) };
  }, refresh ? 30_000 : 10 * 60_000);
}
