import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, get as httpsGet } from 'node:https';
import { isIP } from 'node:net';
import { request as httpRequest } from 'node:http';
import { readFile, writeFile, mkdir, mkdtemp, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';
import { httpsOrigin, readDeployment } from '../lib/deployment.mjs';
import { buildPages } from '../lib/pages.mjs';

const live = Boolean(process.env.SITE_URL);
const staged = live && process.env.YORU_TEST_STAGE_PAGES === '1';
const hosted = !live && process.env.YORU_TEST_HOSTED === '1';
const reportName = staged ? 'pages-staged' : live ? 'pages-live' : hosted ? 'pages-hosted' : 'pages-local';
const site = process.env.SITE_URL || 'https://localhost:4374';
const backend = staged ? httpsOrigin((await readDeployment()).backendOrigin) : live ? httpsOrigin((await (await fetch(`${site}/build.json`, { cache: 'no-store', signal: AbortSignal.timeout(15000) })).json()).backendOrigin) : 'https://127.0.0.1:4474';
const backendIP = process.env.YORU_TEST_BACKEND_IP || '';
if (backendIP && (!live || isIP(backendIP) !== 4)) throw new Error('YORU_TEST_BACKEND_IP requires a live site and an IPv4 address.');
const temporaryRoot = path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode');
const directory = await mkdtemp(path.join(temporaryRoot, 'yoru-pages-check-'));
const report = { site, backend, live, staged, hosted, backendIP: backendIP || null, startedAt: new Date().toISOString(), checks: [], browserErrors: [], misplacedRequests: [], networkErrors: [], dataResponses: [] };
const username = `pages_${randomBytes(6).toString('hex')}`;
const password = randomBytes(24).toString('base64url');
const watchAlias = process.env.YORU_TEST_ALIAS || 'sousou-no-frieren';
const watchProvider = process.env.YORU_TEST_PROVIDER || 'anilibria';
let serverProcess, staticServer, backendProxy, browser, userId;
const check = name => { report.checks.push(name); console.log(`OK ${name}`); };
const output = path.join(ROOT, 'verification');
await mkdir(output, { recursive: true });
async function newContext(options) {
  const context = await browser.newContext(options);
  if (staged) await context.route(`${site}/**`, async route => {
    const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
    const file = path.resolve(directory, 'staged-site', `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!file.startsWith(`${path.join(directory, 'staged-site')}${path.sep}`)) return route.abort();
    await route.fulfill({ path: file });
  });
  return context;
}
try {
  if (staged) await buildPages({ outputDirectory: path.join(directory, 'staged-site'), deployment: { siteOrigin: site, backendOrigin: backend } });
  if (!live) {
    const artifact = path.join(directory, 'site');
    await buildPages({ outputDirectory: artifact, deployment: { siteOrigin: site, backendOrigin: backend } });
    serverProcess = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, HOST: '127.0.0.1', PORT: '4473', HTTPS_PORT: '4474', YORU_DATA_DIR: directory, YORU_FRONTEND_ORIGIN: site, YORU_PUBLIC_ORIGIN: hosted ? backend : '', YORU_PROXY_ADDRESSES: '127.0.0.1,::1' }, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Isolated backend startup timed out')), 15000);
      serverProcess.on('error', error => { clearTimeout(timer); reject(error); });
      serverProcess.on('exit', code => { clearTimeout(timer); reject(new Error(`Isolated backend exited: ${code}`)); });
      serverProcess.stdout.on('data', bytes => { if (String(bytes).includes(backend)) { clearTimeout(timer); resolve(); } });
    });
    const tls = { key: await readFile(path.join(ROOT, 'private', 'localhost-key.pem')), cert: await readFile(path.join(ROOT, 'private', 'localhost-cert.pem')) };
    if (hosted) {
      backendProxy = createServer(tls, (req, res) => {
        const upstream = httpRequest({ hostname: '127.0.0.1', port: 4473, path: req.url, method: req.method, headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-real-ip': req.socket.remoteAddress } }, response => {
          res.writeHead(response.statusCode, response.headers);
          response.pipe(res);
        });
        upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
        res.on('close', () => upstream.destroy());
        req.pipe(upstream);
      });
      await new Promise(resolve => backendProxy.listen(4474, '127.0.0.1', resolve));
    }
    staticServer = createServer(tls, async (req, res) => {
      const url = new URL(req.url, site);
      const file = path.resolve(artifact, `.${url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)}`);
      if (!file.startsWith(`${artifact}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) { res.writeHead(404); return res.end(); }
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      res.end(await readFile(file));
    });
    await new Promise(resolve => staticServer.listen(4374, '127.0.0.1', resolve));
  }
  browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--test-third-party-cookie-phaseout', ...(backendIP ? [`--host-resolver-rules=MAP ${new URL(backend).hostname} ${backendIP}`] : [])] });
  const first = await newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
  const page = await first.newPage();
  page.on('pageerror', error => report.browserErrors.push(error.message));
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname.startsWith('/data/')) report.dataResponses.push({ path: url.pathname, provider: url.searchParams.get('provider'), status: response.status() });
    if (response.status() >= 400) report.networkErrors.push({ path: url.pathname.startsWith('/media/') ? '/media/[signed]' : url.pathname, status: response.status() });
  });
  page.on('requestfailed', request => {
    const url = new URL(request.url());
    report.networkErrors.push({ path: url.pathname.startsWith('/media/') ? '/media/[signed]' : url.pathname, error: request.failure()?.errorText });
  });
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.origin === site && /^\/(?:data|account|media)\//.test(url.pathname)) report.misplacedRequests.push(url.pathname);
  });
  await page.goto(site, { waitUntil: 'domcontentloaded' });
  await page.locator('#hero-title').waitFor();
  await page.waitForFunction(() => document.documentElement.dataset.appReady === 'true' && !state.account.initializing);
  assert.equal(await page.evaluate(() => BACKEND_ORIGIN), backend);
  assert.ok(await page.locator('script[src*="application.js?v="]').count());
  assert.match(await page.locator('body').evaluate(body => getComputedStyle(body).fontFamily), /Onest/);
  await page.screenshot({ path: path.join(output, `${reportName}-desktop.png`), fullPage: true });
  check('The actual static build serves the YORU home, Onest fonts and application on the Pages origin');
  await page.locator('#global-search').fill('5 невест');
  await page.locator('#search-form').evaluate(form => form.requestSubmit());
  await page.locator('#catalog-results .anime-card').first().waitFor({ timeout: 45000 });
  const found = await page.evaluate(() => state.catalogSession.items.map(({ alias, name, english, year, provider }) => ({ alias, name, english, year, provider })));
  assert.ok(found.some(item => item.year === 2019) && found.some(item => item.year === 2021), `Missing Five Brides seasons: ${JSON.stringify(found)}`);
  report.search = found;
  check('Cross-origin catalog search returns both real Five Brides seasons');
  await page.locator('#profile-button').click();
  await page.locator('[data-action="auth-mode"][data-mode="register"]').click();
  await page.locator('#auth-username').fill(username);
  await page.locator('#auth-password').fill(password);
  await page.locator('#auth-form input[name="confirm"]').fill(password);
  await page.locator('#auth-form button[type="submit"]').click();
  await page.locator('.account-banner').waitFor({ timeout: 45000 });
  userId = await page.evaluate(() => state.account.user.id);
  const cookie = (await first.cookies()).find(item => item.name === '__Host-yoru_pages_session');
  assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'None' && cookie.partitionKey);
  assert.equal(await page.evaluate(() => /yoru.*session/.test(document.cookie)), false);
  report.session = { secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite, partitioned: Boolean(cookie.partitionKey) };
  check('Registration uses an HttpOnly partitioned session with third-party-cookie restrictions enabled');
  await page.reload();
  await page.locator('.account-banner').waitFor();
  assert.equal(await page.locator('.account-banner h2').textContent(), username);
  check('The cross-site account session survives a full page reload');
  await page.goto(`${site}/#/`);
  await page.locator('.hero [data-action="favorite"]').click();
  await page.waitForFunction(() => state.account.status === 'saved' && state.library.favorites.length === 1);
  const second = await newContext({ viewport: { width: 390, height: 844 } });
  const other = await second.newPage();
  other.on('pageerror', error => report.browserErrors.push(error.message));
  await other.goto(`${site}/#/account`);
  await other.locator('#profile-button').click();
  await other.locator('#auth-username').fill(username);
  await other.locator('#auth-password').fill(password);
  await other.locator('#auth-form button[type="submit"]').click();
  await other.locator('.account-banner').waitFor();
  assert.equal(await other.evaluate(() => state.library.favorites.length), 1);
  check('A second browser context logs in and receives the saved collection');
  const csrfRejected = await page.evaluate(async () => (await backendFetch('/account/library', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Yoru-Request': '1' }, body: JSON.stringify({ revision: state.account.revision, library: { favorites: [], history: {} } }) })).status);
  assert.equal(csrfRejected, 403);
  check('Cross-origin collection changes still require the account CSRF token');
  await page.goto(`${site}/#/watch/${encodeURIComponent(watchAlias)}?episode=1&voice=${encodeURIComponent(watchProvider)}`);
  await page.locator('#anime-video').waitFor();
  await page.waitForFunction(() => state.player?.video.readyState >= 3 && state.player.video.currentTime > 2, null, { timeout: 90000 });
  const playback = await page.evaluate(() => ({ width: state.player.video.videoWidth, height: state.player.video.videoHeight, audio: state.player.video.webkitAudioDecodedByteCount, frames: state.player.video.webkitDecodedFrameCount, controls: state.player.video.controls }));
  assert.ok(playback.width >= 1280 && playback.audio > 0 && playback.frames > 0 && !playback.controls);
  report.playback = playback;
  assert.equal(await page.evaluate(() => state.player.provider), watchProvider);
  check(`The Pages player decodes real ${watchProvider} 720p video and audio through the backend`);
  if (process.env.YORU_TEST_VOICES === '1') {
    await page.waitForFunction(() => state.player.voices?.voices.some(v => v.provider === 'dreamcast'), null, {timeout:60000});
    await page.locator('#voice-select').selectOption('dreamcast');
    await page.waitForFunction(() => state.player.provider === 'dreamcast' && !state.player.loading && state.player.video.readyState >= 3 && state.player.video.webkitAudioDecodedByteCount > 0, null, {timeout:90000});
    check('Dream Cast decodes real video and audio through the separate backend');
  }
  await page.evaluate(() => { state.player.video.currentTime = 37; });
  await page.waitForFunction(() => state.player.video.currentTime > 38, null, { timeout: 30000 });
  await page.evaluate(() => state.player.video.pause());
  await page.waitForFunction(() => state.account.status === 'saved');
  await page.locator('#quality-select').selectOption('480');
  await page.waitForFunction(() => state.player.video.readyState >= 3 && !state.player.loading, null, { timeout: 60000 });
  assert.ok(await page.evaluate(() => state.player.video.paused && state.player.video.currentTime >= 37));
  await other.reload();
  await other.locator('.account-banner').waitFor();
  assert.ok(await other.evaluate(alias => state.library.history[alias].position >= 37, watchAlias));
  check('Quality changes preserve paused position and viewing history syncs to another device');
  if (process.env.YORU_TEST_VOICES === '1') {
    assert.equal(await other.evaluate(alias => state.library.history[alias].release.provider, watchAlias), 'dreamcast');
    await other.goto(`${site}/#/watch/${encodeURIComponent(watchAlias)}?episode=1`);
    await other.waitForFunction(() => state.player?.provider === 'dreamcast' && !state.player.loading && state.player.video.readyState >= 3 && state.player.video.currentTime >= 37 && state.player.video.webkitAudioDecodedByteCount > 0, null, {timeout:90000});
    check('A second device restores the account’s selected studio and playback position');
  }
  await page.goto(`${site}/#/`);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `Layout overflows at ${width}`);
    if (width === 390) await page.screenshot({ path: path.join(output, `${reportName}-mobile.png`), fullPage: true });
  }
  check('The hosted interface fits 320, 390, 768 and 1440px');
  const denied = backendIP ? await new Promise((resolve, reject) => {
    httpsGet(`${backend}/data/home`, { headers: { Origin: 'https://evil.example' }, signal: AbortSignal.timeout(20_000), lookup: (_host, options, callback) => callback(null, options.all ? [{ address: backendIP, family: 4 }] : backendIP, 4) }, response => {
      response.resume(); resolve(new Response(null, { status: response.statusCode, headers: response.headers }));
    }).on('error', reject);
  }) : await fetch(`${backend}/data/home`, { headers: { Origin: 'https://evil.example', 'tunnl-skip-browser-warning': '1' }, signal: AbortSignal.timeout(20000) });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  check('The live backend refuses requests from an unrelated website');
  await page.goto(`${site}/#/account`);
  await page.locator('.account-banner').waitFor();
  await page.locator('[data-action="logout"]').click();
  await page.locator('.guest-account').waitFor();
  await page.reload();
  await page.locator('.guest-account').waitFor();
  assert.equal((await first.cookies()).some(cookie => cookie.name === '__Host-yoru_pages_session'), false);
  check('Logout removes the partitioned session and stays logged out after reload');
  assert.deepEqual(report.misplacedRequests, []);
  assert.deepEqual(report.browserErrors, []);
  check('Backend requests use the configured server and there are no browser JavaScript errors');
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack;
  const failedPage = browser?.contexts()[0]?.pages()[0];
  report.status = await failedPage?.evaluate(() => ({ route: location.hash, text: document.querySelector('#player-status')?.innerText || document.querySelector('#age-form')?.innerText,
    player: typeof state !== 'undefined' && state.player ? { provider: state.player.provider, loading: state.player.loading, awaitingVoice: state.player.awaitingVoice,
      readyState: state.player.video.readyState, time: state.player.video.currentTime, paused: state.player.video.paused, error: state.player.video.error?.message } : null })).catch(() => null);
  await failedPage?.screenshot({ path: path.join(output, `${reportName}-failure.png`), fullPage: true }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (live && userId && process.env.YORU_TEST_DATABASE) {
    const db = new DatabaseSync(path.resolve(process.env.YORU_TEST_DATABASE));
    try { db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;'); db.prepare('DELETE FROM users WHERE id=? AND username=?').run(userId, username); }
    finally { db.close(); }
  }
  serverProcess?.kill();
  if (backendProxy) { backendProxy.closeAllConnections(); await new Promise(resolve => backendProxy.close(resolve)); }
  if (staticServer) { staticServer.closeAllConnections(); await new Promise(resolve => staticServer.close(resolve)); }
  report.finishedAt = new Date().toISOString();
  if (live && userId) report.testAccount = { id: userId, username, cleanupDatabaseProvided: Boolean(process.env.YORU_TEST_DATABASE) };
  await writeFile(path.join(output, `${reportName}-browser-report.json`), JSON.stringify(report, null, 2));
}
