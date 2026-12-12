import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ROOT, SourceError } from './lib/source.mjs';
import { getCatalog, getRelease } from './lib/catalog.mjs';
import { createMediaRelay, normalizeByteRange } from './lib/media.mjs';
import { createAdmission } from './lib/admission.mjs';
import { readTextLimited } from './lib/response-body.mjs';
import { getVoiceOptions, getVoiceEpisode, VOICES } from './lib/voices.mjs';
import { getCatalogVoices } from './lib/catalog-voices.mjs';
import { createVoiceContext } from './lib/voice-context.mjs';
import { createAccounts, AccountError, readJSON } from './lib/accounts.mjs';
import { createAgeAccess, adultOnDate, needsAgeConfirmation } from './lib/age-access.mjs';
import { createMediaAnalysis } from './lib/media-analysis.mjs';
import { HTTP_PORT, HTTPS_PORT, BIND_ADDRESSES, ALLOWED_HOSTS, LOCAL_URL, VPN_URLS, getTLS } from './lib/network.mjs';
import { tunnelState, isTunnelRequest, clientAddress } from './lib/public-access.mjs';
import { createPage } from './lib/page.mjs';
import { createApplication } from './lib/application.mjs';
import { readDeployment } from './lib/deployment.mjs';
import { appendVary, createFrontendAccess } from './lib/frontend-access.mjs';
import { createHostedAccess, createVercelAccess, isSecureRequest } from './lib/hosting.mjs';

const serverless = process.env.VERCEL === '1';
const deployment = await readDeployment();
const hosted = serverless ? createVercelAccess(process.env, { backendOrigin: deployment.backendOrigin }) : createHostedAccess();
const tls = hosted ? null : await getTLS();
const frontendAccess = createFrontendAccess(deployment.siteOrigin);
const accounts = await createAccounts(path.join(process.env.YORU_DATA_DIR || path.join(ROOT, 'private'), 'accounts.sqlite'), { frontendOrigin: deployment.siteOrigin, passwordJobs: hosted ? 1 : 2, databaseUrl: process.env.YORU_DATABASE_URL || '', initializeDatabase: !serverless });
const signingSecret = process.env.YORU_MEDIA_SECRET ? Buffer.from(process.env.YORU_MEDIA_SECRET, 'hex') : randomBytes(32);
const media = createMediaRelay(signingSecret);
const voiceContexts = createVoiceContext(signingSecret);
const ageAccess = createAgeAccess(signingSecret);
const analysis = await createMediaAnalysis(path.join(process.env.YORU_DATA_DIR || path.join(ROOT, 'private'), 'accounts.sqlite'), { databaseUrl: process.env.YORU_DATABASE_URL || '', initialize: !serverless, workerSecret: process.env.YORU_ANALYSIS_SECRET || '' });
const admission = createAdmission();
const PUBLIC = path.join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.json': 'application/json; charset=utf-8' };
const page = await createPage(PUBLIC);
const application = await createApplication(PUBLIC);
const applicationGzip = gzipSync(application, { level: 9 });
const applicationETag = createHash('sha256').update(application).digest('hex').slice(0, 24);
const compressedAssets = new Map();

function acceptsGzip(req) {
  return String(req.headers['accept-encoding'] || '').split(',').some(value => {
    const [encoding, ...parameters] = value.trim().split(';');
    return encoding === 'gzip' && !parameters.some(parameter => /^q\s*=\s*0(?:\.0*)?$/.test(parameter.trim()));
  });
}

function json(res, status, data, req, options = {}) {
  const body = JSON.stringify(data);
  const compress = req && body.length > 1024 && acceptsGzip(req);
  if (req) appendVary(res, 'Accept-Encoding');
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store', ...(serverless && options.vercelCache ? { 'Vercel-CDN-Cache-Control': options.vercelCache } : {}), ...(compress ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(compress ? gzipSync(body) : body);
}

function forClient(release) {
  const { studioEpisodes, ...publicRelease } = release;
  return {
    ...publicRelease,
    ageConfirmationRequired: needsAgeConfirmation(release),
    ...voiceContexts.issue(release),
    episodes: release.episodes.map(episode => ({
      ...episode,
      sources: release.restriction ? {} : Object.fromEntries(Object.entries(episode.sources).map(([quality, url]) => [quality, media.wrap(url, { adult: needsAgeConfirmation(release) })]).filter(([, url]) => url)),
    })),
  };
}

export async function handleRequest(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' ${page.scriptHash}; style-src 'self' ${page.styleHash}; img-src 'self' https://cdn.anilibria.top https://cdn.aniliberty.top https://cache.dreamerscast.com https://anidub.com https://www.anidub.com data:; font-src 'self'; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'`);
  try {
    if (hosted) {
      const denied = hosted.check(req);
      if (denied) return json(res, denied.status, { error: denied.error });
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    const host = new URL(`https://${req.headers.host || ''}`);
    if (!hosted && !ALLOWED_HOSTS.has(host.hostname)) {
      const tunnel = await tunnelState();
      req.publicTunnel = isTunnelRequest(req, tunnel);
      if (!req.publicTunnel) return json(res, 421, { error: 'Недопустимый адрес сайта.' });
      req.tunnelProvider = tunnel.provider;
    }
    const url = new URL(req.url, `https://${req.headers.host}`);

    if (url.pathname === '/health' && ['GET', 'HEAD'].includes(req.method) && !isSecureRequest(req)) return json(res, 200, { ok: true, service: 'yoru', source: 'public HTML', externalApi: false, https: true });
    if (!isSecureRequest(req)) {
      if (!['GET', 'HEAD'].includes(req.method)) return json(res, 426, { error: 'Для входа и регистрации открой сайт через HTTPS.' });
      if (req.socket.remoteAddress === '127.0.0.1' && ['127.0.0.1', 'localhost'].includes(host.hostname)) {
        if (url.pathname === '/') {
          const html = `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>YORU — открываем кинотеатр</title><p>Переносим гостевую коллекцию и открываем YORU…</p><p><a href="https://${host.hostname}:${HTTPS_PORT}/">Открыть YORU</a></p><script src="/upgrade.js" data-https-port="${HTTPS_PORT}"></script></html>`;
          res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
          return res.end(req.method === 'HEAD' ? undefined : html);
        }
        if (url.pathname === '/upgrade.js') {
          res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
          return res.end(req.method === 'HEAD' ? undefined : await readFile(path.join(PUBLIC, 'upgrade.js')));
        }
      }
      res.writeHead(308, { Location: `https://${host.hostname}:${HTTPS_PORT}${url.pathname}${url.search}`, 'Cache-Control': 'no-store' });
      return res.end();
    }
    const access = frontendAccess.check(req, res, url.pathname);
    if (access?.status === 204) { res.writeHead(204); return res.end(); }
    if (access) return json(res, access.status, { error: access.error }, req);
    if (url.pathname === '/health' && ['GET', 'HEAD'].includes(req.method)) return json(res, 200, { ok: true, service: 'yoru', source: 'public HTML', externalApi: false, https: true, ...(!hosted && !req.publicTunnel ? { localUrl: LOCAL_URL, vpnUrls: VPN_URLS } : {}) });
    if (url.pathname.startsWith('/data/') && ['GET', 'HEAD'].includes(req.method)) {
      await accounts.limitPublicData(req, { voices: url.pathname.startsWith('/data/voices/'), catalogVoices: url.pathname === '/data/catalog-voices' });
    }
    if (await analysis.handleWorker(req, res, url.pathname, json, { media, ageAccess })) return;
    if (url.pathname === '/account/age-confirm') {
      if (req.method !== 'POST') throw new SourceError('Метод не поддерживается.', 405);
      if (![deployment.siteOrigin, `https://${req.headers.host}`].includes(req.headers.origin) || req.headers['x-yoru-request'] !== '1') throw new SourceError('Запрос с другого сайта запрещён.', 403);
      await accounts.limitPublicData(req);
      const body = await readJSON(req, 1000);
      if (body.confirmed !== true || !adultOnDate(body.birthDate)) throw new SourceError('Этот просмотр доступен только с 18 лет.', 403);
      return json(res, 200, ageAccess.issue(), req);
    }
    if (await accounts.handle(req, res, url.pathname, json)) return;
    if (!['GET', 'HEAD'].includes(req.method)) return json(res, 405, { error: 'Метод не поддерживается.' });

    if (url.pathname === '/' || url.pathname === '/index.html') {
      const home = await readFile(path.join(ROOT, 'data', 'home.json'), 'utf8').then(JSON.parse).catch(() => null);
      const html = Buffer.from(page.render(home));
      const compress = acceptsGzip(req);
      const body = compress ? gzipSync(html) : html;
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Content-Length': body.length, 'Cache-Control': 'no-store', Vary: 'Accept-Encoding', ...(compress ? { 'Content-Encoding': 'gzip' } : {}) });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }

    if (url.pathname === '/data/home') {
      let home;
      try { home = JSON.parse(await readFile(path.join(ROOT, 'data', 'home.json'), 'utf8')); }
      catch { const catalog = await getCatalog(); home = { featured: catalog.items[0]?.alias, popular: catalog.items, latest: catalog.items, total: catalog.total }; }
      return json(res, 200, home, req);
    }

    if (url.pathname === '/data/catalog') {
      const options = Object.fromEntries(url.searchParams);
      if (options.provider && !Object.hasOwn(VOICES, options.provider)) throw new SourceError('Неизвестная студия озвучки.', 400);
      return json(res, 200, await getCatalog(options), req);
    }

    if (url.pathname === '/data/catalog-voices') {
      return json(res, 200, await getCatalogVoices(url.searchParams), req);
    }

    const voiceRoute = url.pathname.match(/^\/data\/voices\/([a-z0-9][a-z0-9-]{0,179})(?:\/([a-z]+)\/(\d+(?:\.\d+)?))?$/i);
    if (voiceRoute) {
      const provider = voiceRoute[2] || url.searchParams.get('provider');
      if (provider === 'studioband') return json(res, 410, { error: 'Студийная Банда больше не доступна в YORU. Выбери AniLibria, Dream Cast или AniDUB.' }, req);
      if (provider !== null && !Object.hasOwn(VOICES, provider)) throw new SourceError('Неизвестная студия озвучки.', 400);
      const context = voiceContexts.read(url.searchParams.get('context'), voiceRoute[1]);
      const release = context && provider ? context : await getRelease(voiceRoute[1]);
      if (!voiceRoute[2]) return json(res, 200, await getVoiceOptions(release, provider), req);
      ageAccess.require(release, req.headers['x-yoru-age']);
      const episode = await getVoiceEpisode(release, voiceRoute[2], Number(voiceRoute[3]));
      ageAccess.require(episode, req.headers['x-yoru-age']);
      const adult = needsAgeConfirmation(release) || needsAgeConfirmation(episode);
      return json(res, 200, { ...episode, sources: Object.fromEntries(Object.entries(episode.sources).map(([quality, value]) => [quality, media.wrap(value, { adult })]).filter(([, value]) => value)) }, req);
    }

    const analysisRoute = url.pathname.match(/^\/data\/analysis\/([a-z0-9][a-z0-9-]{0,179})\/(anilibria|dreamcast|anidub)\/(\d+(?:\.\d+)?)$/i);
    if (analysisRoute) {
      const release = voiceContexts.read(url.searchParams.get('context'), analysisRoute[1]) || await getRelease(analysisRoute[1]);
      ageAccess.require(release, req.headers['x-yoru-age']);
      const episode = await getVoiceEpisode(release, analysisRoute[2], Number(analysisRoute[3]));
      ageAccess.require(episode, req.headers['x-yoru-age']);
      return json(res, 200, await analysis.request(release, episode), req);
    }

    const subtitlesRoute = url.pathname.match(/^\/data\/subtitles\/([a-f0-9]{64})\.vtt$/);
    if (subtitlesRoute) {
      const text = await analysis.subtitles(subtitlesRoute[1], ageAccess, url.searchParams.get('age') || req.headers['x-yoru-age']);
      res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'private, no-store' });
      return res.end(req.method === 'HEAD' ? undefined : text);
    }

    if (url.pathname.startsWith('/data/release/')) {
      const alias = decodeURIComponent(url.pathname.slice('/data/release/'.length));
      if (/^(?:anidub|animevost)-/.test(alias) && !/^anidub-[1-9]\d{0,6}$/.test(alias)) return json(res, 410, { error: 'Этот старый адрес больше не доступен. Найди аниме в общем каталоге.' });
      const refresh = url.searchParams.get('refresh') === '1';
      const release = await getRelease(alias, { refresh });
      return json(res, 200, forClient(release), req);
    }

    if (url.pathname.startsWith('/media/')) {
      const signed = media.read(url.pathname.slice('/media/'.length));
      if (!signed) return json(res, 403, { error: 'Недопустимый адрес медиа.' });
      const remote = signed.url;
      const ageToken = url.searchParams.get('age') || req.headers['x-yoru-age'];
      if (signed.adult) ageAccess.require({ age: '18+' }, ageToken);
      const range = normalizeByteRange(req.headers.range);
      if (range === null) {
        res.setHeader('Content-Range', 'bytes */*');
        return json(res, 416, { error: 'Некорректный диапазон видео.' }, req);
      }
      const permit = admission.media(clientAddress(req));
      if (!permit.allowed) {
        res.setHeader('Retry-After', String(permit.retryAfter));
        return json(res, permit.status, { error: permit.status === 429 ? 'Слишком много запросов к видео. Подожди немного.' : 'Сейчас слишком много одновременных запросов. Попробуй ещё раз.' }, req);
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 35_000);
      res.on('close', () => controller.abort());
      let upstream;
      try {
        const headers = {};
        if (range) headers.Range = range;
        upstream = await media.fetchUpstream(remote, { headers, signal: controller.signal });
        if (!upstream.ok) {
          await upstream.body?.cancel();
          return json(res, upstream.status === 404 ? 404 : 502, { error: 'Видеосервер выбранной озвучки временно недоступен.' });
        }
        const isPlaylist = new URL(remote).pathname.endsWith('.m3u8');
        if (isPlaylist) {
          const text = media.rewritePlaylist(await readTextLimited(upstream, 2_000_000), remote, 2_000_000, { adult: signed.adult, ageToken });
          res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'private, max-age=60' });
          return res.end(req.method === 'HEAD' ? undefined : text);
        }
        const responseHeaders = { 'Content-Type': upstream.headers.get('content-type') || 'video/mp2t', 'Cache-Control': 'private, max-age=3600' };
        for (const key of ['content-length', 'content-range', 'accept-ranges']) {
          if (upstream.headers.has(key)) responseHeaders[key] = upstream.headers.get(key);
        }
        res.writeHead(upstream.status, responseHeaders);
        if (req.method === 'HEAD') { await upstream.body?.cancel(); return res.end(); }
        await pipeline(Readable.fromWeb(upstream.body), res);
        return;
      } finally { clearTimeout(timeout); upstream?.releaseUpstream?.(); permit.release(); }
    }

    if (url.pathname === '/application.js') {
      const compress = acceptsGzip(req);
      const etag = `"${applicationETag}${compress ? '-gzip' : ''}"`;
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('ETag', etag);
      if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
      const body = compress ? applicationGzip : application;
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Content-Length': body.length, ...(compress ? { 'Content-Encoding': 'gzip' } : {}) });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }

    const requested = url.pathname === '/vendor/hls.min.js'
      ? path.join(ROOT, 'node_modules', 'hls.js', 'dist', 'hls.min.js')
      : path.resolve(PUBLIC, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
    if (!requested.startsWith(`${PUBLIC}${path.sep}`) && url.pathname !== '/vendor/hls.min.js') return json(res, 403, { error: 'Доступ запрещён.' });
    const info = await stat(requested).catch(() => null);
    if (!info?.isFile()) return json(res, 404, { error: 'Страница не найдена.' });
    const compress = info.size > 1024 && /\.(?:js|css|svg|json)$/.test(requested) && acceptsGzip(req);
    const etag = `W/"${info.size}-${Math.trunc(info.mtimeMs)}${compress ? '-gzip' : ''}"`;
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
    if (compress) {
      let cached = compressedAssets.get(requested);
      if (cached?.etag !== etag) {
        cached = { etag, body: gzipSync(await readFile(requested)) };
        compressedAssets.set(requested, cached);
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(requested)] || 'application/octet-stream', 'Content-Length': cached.body.length, 'Content-Encoding': 'gzip', 'Cache-Control': url.pathname.startsWith('/assets/') || url.pathname.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache', ETag: etag });
      return res.end(req.method === 'HEAD' ? undefined : cached.body);
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(requested)] || 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': url.pathname.startsWith('/assets/') || url.pathname.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache', ETag: etag });
    if (req.method === 'HEAD') return res.end();
    await pipeline(createReadStream(requested), res);
  } catch (error) {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) return res.destroy();
    if (!(error instanceof SourceError) && !(error instanceof AccountError)) console.error(error.message);
    if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
    json(res, error.status || 502, { error: error instanceof SourceError || error instanceof AccountError ? error.message : 'Не удалось загрузить данные. Попробуйте ещё раз.', ...(error.code === 'AGE_REQUIRED' ? { code: error.code } : {}), ...(error instanceof SourceError && error.sourceFailures ? { sourceFailures: error.sourceFailures } : {}) });
  }
}

const servers = [];
for (const address of serverless ? [] : hosted ? [hosted.address] : BIND_ADDRESSES) {
  for (const [secure, port] of hosted ? [[false, hosted.port]] : [[false, HTTP_PORT], [true, HTTPS_PORT]]) {
    const server = secure ? https.createServer(tls, handleRequest) : http.createServer(handleRequest);
    server.requestTimeout = 45_000;
    server.headersTimeout = 15_000;
    server.maxHeadersCount = 60;
    server.listen(port, address, () => console.log(`YORU — ${secure ? 'https' : 'http'}://${address}:${port}${hosted ? ` → ${hosted.origin}` : ''}`));
    server.on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? `Порт ${port} занят на ${address}.` : error.message);
      process.exitCode = 1;
    });
    servers.push(server);
  }
}

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => process.exit(1), 25_000);
  deadline.unref();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  await accounts.close();
  await analysis.close();
  clearTimeout(deadline);
}
if (!serverless) {
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
