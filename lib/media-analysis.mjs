import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createAccountDatabase } from './account-database.mjs';
import { readJSON } from './accounts.mjs';
import { getCatalog, getRelease } from './catalog.mjs';
import { getVoiceEpisode } from './voices.mjs';
import { needsAgeConfirmation } from './age-access.mjs';
import { SourceError } from './source.mjs';

export const ANALYSIS_VERSION = 2;
const hash = value => createHash('sha256').update(value).digest('hex');
export function analysisKey(episode) {
  const source = new URL(episode.sourceUrl);
  const aniDubId = episode.provider === 'anidub' && /^(?:www\.)?anidub\.com$/.test(source.hostname) && source.pathname.match(/^\/(\d+)-[^/]+\.html$/)?.[1];
  const release = aniDubId ? `anidub:${aniDubId}` : episode.sourceUrl;
  const paths = Object.entries(episode.sources).sort(([a], [b]) => Number(a) - Number(b)).map(([quality, value]) => {
    const url = new URL(value);
    // AniDUB rotates a storage mount and host while keeping the content hash,
    // season directory and rendition. Those rotations do not change the video.
    const pathname = episode.provider === 'anidub' && /^cdn\d+\.anivids\.link$/.test(url.hostname) && /^\/vod\d+\/s\d+\/[a-f0-9]{24,40}\//.test(url.pathname) ? url.pathname.replace(/^\/vod\d+/, '') : url.pathname;
    return `${quality}:${pathname}`;
  });
  return hash(JSON.stringify([ANALYSIS_VERSION, episode.provider, release, episode.number, paths]));
}

const interval = (value, duration, maximum) => value && Number.isFinite(value.startAt) && Number.isFinite(value.endAt) && value.startAt >= 0 && value.endAt > value.startAt + 1 && value.endAt <= duration && value.endAt - value.startAt <= maximum ? { startAt: value.startAt, endAt: value.endAt } : null;
export function validateAnalysis(data) {
  if (!data || data.version !== ANALYSIS_VERSION || !Number.isFinite(data.duration) || data.duration < 10 || data.duration > 4 * 3600) throw new SourceError('Некорректный результат обработки.', 400);
  const clean = { version: ANALYSIS_VERSION, duration: data.duration, opening: interval(data.opening, data.duration, 240), ending: interval(data.ending, data.duration, 300), ads: [], transcript: [] };
  if (!Array.isArray(data.ads) || data.ads.length > 100 || !Array.isArray(data.transcript) || data.transcript.length > 15000) throw new SourceError('Слишком большой результат обработки.', 400);
  for (const ad of data.ads) {
    const span = interval(ad, data.duration, ad.action === 'skip' ? 120 : 180);
    if (!span || !['mute', 'skip'].includes(ad.action) || ad.brand !== '1xbet' || !Number.isFinite(ad.confidence) || ad.confidence < 0.9 || ad.action === 'skip' && (ad.confidence < 0.98 || ad.evidence !== 'fullscreen-ocr-and-speech')) throw new SourceError('Неподтверждённые границы рекламы.', 400);
    clean.ads.push({ ...span, action: ad.action, brand: ad.brand });
  }
  clean.ads.sort((a, b) => a.startAt - b.startAt);
  for (const cue of data.transcript) {
    if (!Number.isFinite(cue.startAt) || !Number.isFinite(cue.endAt) || cue.startAt < 0 || cue.endAt <= cue.startAt || cue.endAt > data.duration + 0.5 || typeof cue.text !== 'string' || cue.text.length > 2000) throw new SourceError('Некорректная расшифровка.', 400);
    clean.transcript.push({ startAt: cue.startAt, endAt: Math.min(data.duration, cue.endAt), text: cue.text.replace(/[\u0000-\u0008\u000b-\u001f]/g, '') });
  }
  return clean;
}

export function transcriptVtt(cues) {
  const timestamp = seconds => new Date(Math.max(0, Math.round(seconds * 1000))).toISOString().slice(11, 23);
  return `WEBVTT\n\n${cues.map(cue => `${timestamp(cue.startAt)} --> ${timestamp(cue.endAt)}\n${cue.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n\s*\n/g, '\n')}\n`).join('\n')}`;
}

export async function createMediaAnalysis(filename, { databaseUrl = '', initialize = true, workerSecret = '', now = Date.now, releaseLoader = getRelease, episodeLoader = getVoiceEpisode } = {}) {
  const db = await createAccountDatabase(filename, { databaseUrl, initialize });
  function publicResult(row) {
    if (!row) return { status: 'unavailable' };
    if (row.state !== 'ready') return { status: row.state, key: row.key };
    const { transcript, adult, ...data } = JSON.parse(row.data);
    return { ...data, status: 'ready', key: row.key, subtitles: transcript?.length ? `/data/subtitles/${row.key}.vtt` : null };
  }
  async function request(release, episode) {
    const key = analysisKey(episode);
    const time = now();
    const adult = needsAgeConfirmation(release) || needsAgeConfirmation(episode);
    const [row] = await db.query(`INSERT INTO media_analysis (key, alias, provider, episode, state, data, requested_at, updated_at, lease, lease_until, attempts)
      VALUES ($1,$2,$3,$4,'queued',$5,$6,$6,'',0,0) ON CONFLICT(key) DO UPDATE SET alias=excluded.alias RETURNING *`, key, release.alias, episode.provider, String(episode.number), JSON.stringify({ adult }), time);
    return publicResult(row);
  }
  async function subtitles(key, ageAccess, token) {
    const [row] = await db.query('SELECT * FROM media_analysis WHERE key=$1 AND state=$2', key, 'ready');
    if (!row) throw new SourceError('Субтитры ещё не готовы.', 404);
    const data = JSON.parse(row.data);
    if (data.adult) ageAccess.require({ age: '18+' }, token);
    return transcriptVtt(data.transcript);
  }
  async function handleWorker(req, res, pathname, json, { media, ageAccess }) {
    if (!pathname.startsWith('/internal/analysis/')) return false;
    const authorization = Buffer.from(String(req.headers.authorization || ''));
    const expected = Buffer.from(`Bearer ${workerSecret}`);
    if (workerSecret.length < 32 || authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) throw new SourceError('Доступ запрещён.', 403);
    if (req.method !== 'POST') throw new SourceError('Метод не поддерживается.', 405);
    const body = await readJSON(req, 6_000_000);
    const time = now();
    if (pathname === '/internal/analysis/preload') {
      if (!['anilibria', 'dreamcast', 'anidub'].includes(body.provider)) throw new SourceError('Некорректная студия.', 400);
      const catalog = await getCatalog({ provider: body.provider, page: 1, sort: 'FRESH_AT_DESC' });
      const known = await db.query('SELECT alias, MAX(updated_at) AS checked_at FROM media_analysis WHERE provider=$1 GROUP BY alias', body.provider);
      const checked = new Map(known.map(row => [row.alias, Number(row.checked_at)]));
      const item = catalog.items.filter(item => item.total > 0).sort((a, b) => (checked.get(a.alias) || 0) - (checked.get(b.alias) || 0))[0];
      if (!item) { json(res, 200, { queued: false }, req); return true; }
      const release = await releaseLoader(item.alias);
      const number = release.episodes.at(-1)?.number;
      if (!number || release.restriction) { json(res, 200, { queued: false }, req); return true; }
      const episode = await episodeLoader(release, body.provider, number);
      json(res, 200, await request(release, episode), req);
    } else if (pathname === '/internal/analysis/enqueue') {
      if (!/^[a-z0-9][a-z0-9-]{0,179}$/i.test(body.alias || '') || !['anilibria', 'dreamcast', 'anidub'].includes(body.provider) || !Number.isFinite(body.episode) || body.episode <= 0 || body.episode > 5000) throw new SourceError('Некорректный релиз.', 400);
      const release = await releaseLoader(body.alias);
      const episode = await episodeLoader(release, body.provider, body.episode);
      json(res, 200, await request(release, episode), req);
    } else if (pathname === '/internal/analysis/claim') {
      if (body.key !== undefined && !/^[a-f0-9]{64}$/.test(body.key)) throw new SourceError('Некорректное задание.', 400);
      await db.query('UPDATE media_analysis SET state=$1 WHERE state=$2 AND lease_until<$3 AND attempts>=3', 'failed', 'processing', time);
      const lease = randomBytes(24).toString('hex');
      const [row] = await db.query(`UPDATE media_analysis SET state='processing', lease=$1, lease_until=$2, updated_at=$3, attempts=attempts+1
        WHERE key=(SELECT key FROM media_analysis WHERE (state='queued' OR (state='processing' AND lease_until<$3)) AND attempts<3 AND ($4='' OR key=$4) ORDER BY requested_at LIMIT 1)
        AND (state='queued' OR (state='processing' AND lease_until<$3)) RETURNING *`, lease, time + 90 * 60_000, time, body.key || '');
      if (!row) { json(res, 200, { job: null }, req); return true; }
      try {
        const release = await releaseLoader(row.alias);
        const episode = await episodeLoader(release, row.provider, Number(row.episode));
        if (analysisKey(episode) !== row.key) {
          // New analyzer versions and replaced videos have new identities. Queue
          // the current source once instead of spending all three retries on an
          // obsolete key that can never be completed by the current worker.
          await request(release, episode);
          await db.query('UPDATE media_analysis SET state=$1, lease=$2, lease_until=0, updated_at=$3 WHERE key=$4 AND lease=$5', 'superseded', '', time, row.key, lease);
          json(res, 200, { job: null, superseded: true }, req);
          return true;
        }
        const age = ageAccess.issue().token;
        const wrap = ep => Object.fromEntries(Object.entries(ep.sources).map(([q, value]) => [q, `${media.wrap(value, { adult: true })}?age=${encodeURIComponent(age)}`]));
        let neighbor = null;
        for (const number of [episode.number + 1, episode.number - 1].filter(number => number > 0)) {
          try {
            const next = await episodeLoader(release, row.provider, number);
            neighbor = { number, sources: wrap(next) };
            if (number > episode.number) await request(release, next);
            break;
          }
          catch { /* A last episode may only have a previous neighbor. */ }
        }
        json(res, 200, { job: { key: row.key, lease, alias: row.alias, provider: row.provider, number: episode.number, sources: wrap(episode), opening: episode.opening, ending: episode.ending, neighbor } }, req);
      } catch {
        await db.query('UPDATE media_analysis SET state=$1, lease=$2, lease_until=0, updated_at=$3 WHERE key=$4 AND lease=$5', row.attempts >= 3 ? 'failed' : 'queued', '', time, row.key, lease);
        json(res, 200, { job: null, retryable: true }, req);
      }
    } else if (pathname === '/internal/analysis/complete' || pathname === '/internal/analysis/fail') {
      if (!/^[a-f0-9]{64}$/.test(body.key || '') || !/^[a-f0-9]{48}$/.test(body.lease || '')) throw new SourceError('Некорректное задание.', 400);
      const [row] = await db.query('SELECT * FROM media_analysis WHERE key=$1 AND lease=$2 AND state=$3 AND lease_until>$4', body.key, body.lease, 'processing', time);
      if (!row) throw new SourceError('Задание уже передано другому обработчику.', 409);
      const failed = pathname.endsWith('/fail');
      const data = failed ? { adult: JSON.parse(row.data).adult } : { ...validateAnalysis(body.result), adult: JSON.parse(row.data).adult };
      const rows = await db.query('UPDATE media_analysis SET state=$1, data=$2, updated_at=$3, lease=$4, lease_until=0 WHERE key=$5 AND lease=$6 AND lease_until>$3 RETURNING key', failed ? row.attempts >= 3 ? 'failed' : 'queued' : 'ready', JSON.stringify(data), time, '', body.key, body.lease);
      if (!rows.length) throw new SourceError('Задание устарело.', 409);
      json(res, 200, { ok: true }, req);
    } else throw new SourceError('Неизвестное действие обработчика.', 404);
    return true;
  }
  return { request, subtitles, handleWorker, close: () => db.close() };
}
