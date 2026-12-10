import { unflatten } from 'devalue';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { readTextLimited, ResponseTooLargeError } from './response-body.mjs';
import { upstreamRequests } from './admission.mjs';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const SOURCE = 'https://www.aniliberty.top';
const SOURCE_FALLBACKS = ['https://aniliberty.top', 'https://www.anilibria.top'];
const SOURCE_ORIGINS = new Set([SOURCE, ...SOURCE_FALLBACKS, 'https://anilibria.top']);
const CACHE = process.env.YORU_CACHE_DIR || (process.env.VERCEL === '1' ? path.join(os.tmpdir(), 'yoru-cache') : path.join(ROOT, '.cache'));
const inFlight = new Map();
const identity = value => value;
const emptyRef = value => ({ null: null, false: false, true: true, undefined: undefined, '0': 0, '': '' })[value];

export class SourceError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

function publicNumber(value, maximum) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= maximum ? Math.trunc(parsed) : 0;
}

export function parsePage(html) {
  const script = html.match(/<script\b[^>]*\bid=["']__NUXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!script) throw new SourceError('Источник изменил страницу. Попробуйте открыть релиз на AniLibria.');
  try {
    return unflatten(JSON.parse(script[1]), {
      Reactive: identity, ShallowReactive: identity, Ref: identity, ShallowRef: identity,
      EmptyRef: emptyRef, EmptyShallowRef: emptyRef,
    });
  } catch {
    throw new SourceError('Не удалось прочитать страницу AniLibria. Попробуйте чуть позже.');
  }
}

export function normalizeRelease(item) {
  const poster = typeof item.poster === 'string' ? item.poster : item.poster?.optimized?.preview || item.poster?.preview;
  return {
    id: item.id,
    alias: item.alias,
    name: item.name,
    english: item.nameEnglish || '',
    animeId: Number(item.shikimori?.url?.match(/\/animes\/[a-z]?(\d+)/)?.[1] || item.mal?.url?.match(/\/anime\/(\d+)/)?.[1]) || null,
    year: publicNumber(item.year, 2100),
    type: item.isMovie ? 'Фильм' : item.type || 'ТВ',
    genres: (item.genres || []).map(genre => typeof genre === 'string' ? genre : genre.name),
    age: item.ageRating?.label || '',
    rating: Number(item.mal?.value || item.rating?.average || 0),
    description: item.description || '',
    total: publicNumber(item.episodesTotal || item.episodes?.length, 5000),
    duration: item.averageDuration || 24,
    ongoing: Boolean(item.isOngoing),
    inProduction: Boolean(item.isInProduction),
    day: item.publishDay || '',
    favorites: item.favorites || item.counters?.favorites || 0,
    poster: poster || '',
    thumbnail: item.posterThumbnail || item.poster?.optimized?.thumbnail || poster || '',
    sourceUrl: `${SOURCE}/anime/releases/${encodeURIComponent(item.alias)}`,
    provider: 'anilibria',
    voice: 'AniLibria',
  };
}

export function extractCatalog(html) {
  const page = parsePage(html);
  const catalog = page.data?.['anime:catalog:releases'];
  if (!Array.isArray(catalog?.releases)) throw new SourceError('Не удалось прочитать каталог AniLibria.');
  return {
    total: publicNumber(catalog.total, 1_000_000),
    items: catalog.releases.map(normalizeRelease),
    references: page.data?.['anime:catalog:references'] || null,
  };
}

export function extractRelease(html, alias) {
  const page = parsePage(html);
  const raw = page.data?.[`anime:releases:one:${alias}`];
  if (!raw?.alias) throw new SourceError('Аниме не найдено на AniLibria.', 404);
  return {
    ...normalizeRelease(raw),
    restriction: raw.restriction || null,
    members: (raw.members || []).filter(member => member.role === 'Озвучка').map(member => member.nickname),
    episodes: (raw.episodes || []).map(episode => ({
      id: episode.id,
      number: publicNumber(episode.ordinal, 5000),
      name: episode.name?.replace(/^[«"]|[»"]$/g, '') || `Серия ${episode.ordinal}`,
      duration: episode.duration || 0,
      preview: episode.preview?.optimized?.preview || episode.preview?.preview || '',
      sources: Object.fromEntries([480, 720, 1080].filter(q => episode[`hls${q}`]).map(q => [q, episode[`hls${q}`]])),
      opening: episode.opening,
      ending: episode.ending,
    })).sort((a, b) => a.number - b.number),
  };
}

export async function fetchPage(relative, { signal } = {}) {
  const path = new URL(relative, SOURCE);
  if (path.origin !== SOURCE || !path.pathname.startsWith('/anime/')) throw new SourceError('Недопустимая страница.', 400);
  let lastStatus = 502;
  const failures = [];
  for (const origin of [SOURCE, ...SOURCE_FALLBACKS]) {
    signal?.throwIfAborted();
    const url = new URL(path.pathname + path.search, origin);
    let result;
    try {
      result = await upstreamRequests.run(async () => {
        const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000);
        let current = url;
        for (let redirect = 0; redirect < 4; redirect++) {
          const response = await fetch(current, {
            signal: requestSignal, redirect: 'manual',
            headers: { 'User-Agent': 'Yoru/1.0 (personal anime viewer)', Accept: 'text/html', 'Accept-Language': 'ru-RU,ru;q=0.9' },
          });
          if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get('location');
            await response.body?.cancel();
            if (!location) return { status: 502 };
            const next = new URL(location, current);
            if (!SOURCE_ORIGINS.has(next.origin) || next.username || next.password || !next.pathname.startsWith('/anime/')) return { status: 502 };
            current = next;
            continue;
          }
          if (!response.ok) {
            await response.body?.cancel();
            return { status: response.status };
          }
          try { return { html: await readTextLimited(response, 12_000_000) }; }
          catch (error) { return { error }; }
        }
        return { status: 502 };
      }, { signal });
    } catch (error) {
      failures.push(`${origin}:${error.cause?.code || error.name || 'network'}`);
      continue;
    }
    if (result.status === 404) { lastStatus = 404; failures.push(`${origin}:404`); continue; }
    if (result.status) { lastStatus = 502; failures.push(`${origin}:${result.status}`); continue; }
    if (!result.error) return result.html;
    if (result.error instanceof ResponseTooLargeError) throw new SourceError('Страница источника слишком большая.');
    failures.push(`${origin}:body-${result.error.name || 'network'}`);
  }
  console.error(`AniLibria public hosts unavailable: ${failures.join(', ')}`);
  const error = new SourceError(lastStatus === 404 ? 'Аниме не найдено на AniLibria.' : 'AniLibria временно не отвечает.', lastStatus);
  error.sourceFailures = failures;
  throw error;
}

export async function cached(key, loader, ttl = 30 * 60_000, lifetime = () => ttl) {
  const expiresAfter = value => {
    const duration = Number(lifetime(value));
    return Number.isFinite(duration) ? Math.max(0, duration) : ttl;
  };
  if (inFlight.has(key)) return inFlight.get(key);
  const job = (async () => {
    const filename = path.join(CACHE, `${createHash('sha256').update(key).digest('hex')}.json`);
    let previous;
    try { previous = JSON.parse(await readFile(filename, 'utf8')); } catch { /* first visit */ }
    if (previous && Date.now() - previous.savedAt < (Number.isFinite(previous.expiresAfter) ? previous.expiresAfter : expiresAfter(previous.value))) return { ...previous.value, stale: false };
    try {
      const value = await loader();
      await mkdir(CACHE, { recursive: true });
      await writeFile(filename, JSON.stringify({ savedAt: Date.now(), expiresAfter: expiresAfter(value), value }), 'utf8');
      return { ...value, stale: false };
    } catch (error) {
      if (previous) return { ...previous.value, stale: true };
      throw error;
    }
  })();
  inFlight.set(key, job);
  try { return await job; } finally { inFlight.delete(key); }
}

export function normalizeSearch(value) {
  return String(value || '').trim().slice(0, 150).replace(/(^|\s)5[\s-]*(?=невест)/giu, '$1Пять ').replace(/^(?:go[\s-]?toubun|5[\s-]?toubun)(?:\s+no\s+hanayome)?$/i, 'Пять невест');
}

export async function getCatalog(options = {}) {
  const params = new URLSearchParams();
  const page = Math.max(1, Math.min(200, Number(options.page) || 1));
  const search = normalizeSearch(options.search);
  if (search) params.set('search', search);
  if (page > 1) params.set('page', page);
  if (['FRESH_AT_DESC', 'RATING_DESC', 'YEAR_DESC', 'YEAR_ASC'].includes(options.sort)) params.set('sorting', options.sort);
  if (/^\d{1,2}$/.test(String(options.genre || ''))) params.set('genres', options.genre);
  if (/^(19|20)\d{2}$/.test(String(options.year || ''))) params.set('years', options.year);
  // Read public HTML pages only. There are no requests to the provider's API.
  const relative = `/anime/catalog${params.size ? `?${params}` : ''}`;
  return cached(relative, async () => ({ ...extractCatalog(await fetchPage(relative, { signal: options.signal })), page, pageSize: 30, provider: 'anilibria', voice: 'AniLibria' }));
}

export async function getRelease(alias, { refresh = false } = {}) {
  if (!/^[a-z0-9][a-z0-9-]{0,179}$/i.test(alias)) throw new SourceError('Некорректный адрес аниме.', 400);
  return cached(`release:v2:${alias}${refresh ? ':refresh' : ''}`, async () => extractRelease(await fetchPage(`/anime/releases/${alias}`), alias), refresh ? 30_000 : 60 * 60_000);
}

export async function mapLimit(items, concurrency, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await mapper(items[index], index);
    }
  }));
  return results;
}
