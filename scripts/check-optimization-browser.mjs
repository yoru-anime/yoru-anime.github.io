import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildPages } from '../lib/pages.mjs';
import { ROOT } from '../lib/source.mjs';

const site = 'https://yoru-anime.github.io';
const backend = 'https://backend.example';
const temporaryRoot = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : os.tmpdir();
const directory = await mkdtemp(path.join(temporaryRoot, 'yoru-optimization-check-'));
await buildPages({ outputDirectory: directory, deployment: { siteOrigin: site, backendOrigin: backend } });
const home = JSON.parse(await readFile(path.join(ROOT, 'data', 'home.json'), 'utf8'));
const release = { ...home.popular[0], members: [], episodes: [{ number: 1, name: 'Первая серия', duration: 1440, sources: { 720: '/media/test-playlist' } }] };
const browser = await chromium.launch({ ...(process.platform === 'win32' ? { executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe' } : {}), headless: true });
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = name => { report.checks.push(name); console.log(`OK ${name}`); };
const gate = () => { let release; const ready = new Promise(resolve => { release = resolve; }); return { ready, release }; };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };

async function scenario(run) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.route(`${site}/**`, async route => {
    const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
    const file = path.resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!file.startsWith(`${directory}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) return route.fulfill({ status: 404 });
    await route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
  });
  await context.route(`${backend}/**`, async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/account/me') return route.fulfill({ json: { user: null } });
    if (pathname.startsWith('/data/release/')) return route.fulfill({ json: release });
    if (pathname.startsWith('/data/voices/')) return route.fulfill({ json: { voices: [{ provider: 'anilibria', episodes: [1] }], unavailable: [] } });
    if (pathname === '/data/catalog') return route.fulfill({ json: { items: home.popular.slice(0, 2), total: 2, pageSize: 30 } });
    return route.fulfill({ status: 503, json: { error: 'Test media is intentionally unavailable' } });
  });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  try { await run(page); } finally { await context.close(); }
}

try {
  await scenario(async page => {
    const requests = [];
    page.on('request', request => requests.push(new URL(request.url()).pathname));
    await page.goto(site, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.dataset.appReady === 'true' && !state.account.initializing);
    assert.equal(requests.includes('/player.js'), false);
    assert.equal(requests.includes('/vendor/hls.min.js'), false);
    assert.equal(await page.evaluate(() => typeof watchMarkup), 'undefined');
    check('The home page starts without downloading player controls or HLS');
  });

  await scenario(async page => {
    const account = gate();
    let requests = { release: 0, controls: 0, hls: 0 };
    await page.route('**/account/me', async route => { await account.ready; await route.fulfill({ json: { user: null } }); });
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith('/data/release/')) requests.release++;
      if (pathname === '/player.js') requests.controls++;
      if (pathname === '/vendor/hls.min.js') requests.hls++;
    });
    await page.goto(`${site}/#/watch/${release.alias}?episode=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof window.watchMarkup === 'function' && typeof window.Hls === 'function' && state.releases.size === 1);
    assert.equal(await page.evaluate(() => Boolean(state.account.initializing)), true);
    assert.equal(await page.locator('#anime-video').count(), 0);
    assert.deepEqual(requests, { release: 1, controls: 1, hls: 1 });
    account.release();
    await page.locator('#anime-video').waitFor();
    assert.equal(await page.evaluate(() => state.player.episode.number), 1);
    assert.deepEqual(requests, { release: 1, controls: 1, hls: 1 });
    check('Release, controls and HLS load during the account check without duplicate requests or early playback');
  });

  await scenario(async page => {
    let fail = true;
    await page.route('**/player.js?*', route => fail ? route.abort('connectionreset') : route.fallback());
    await page.goto(`${site}/#/watch/${release.alias}?episode=1`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-action="retry-route"]').waitFor();
    assert.match(await page.locator('#main').innerText(), /управление плеером/);
    fail = false;
    await page.locator('[data-action="retry-route"]').click();
    await page.locator('#anime-video').waitFor();
    const installed = await page.evaluate(() => { window.testInstalledControls = window.watchMarkup; return Boolean(window.watchMarkup); });
    assert.equal(installed, true);
    await page.addScriptTag({ url: await page.evaluate(() => PLAYER_SCRIPT_URL) });
    assert.equal(await page.evaluate(() => window.watchMarkup === window.testInstalledControls), true);
    check('A failed controls download offers a working retry and late scripts install only once');
  });

  await scenario(async page => {
    let count = 0;
    await page.route('**/data/catalog?*', async route => { count++; await route.fallback(); });
    await page.goto(site, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.dataset.appReady === 'true');
    await page.locator('#global-search').fill('Фрирен');
    await page.locator('#search-form').evaluate(form => form.requestSubmit());
    await page.locator('#catalog-results .anime-card').first().waitFor();
    assert.equal(count, 1);
    await page.evaluate(() => navigate('/'));
    await page.locator('#hero-title').waitFor();
    await page.locator('#global-search').fill('Фрирен');
    await page.locator('#search-form').evaluate(form => form.requestSubmit());
    await page.locator('#catalog-results .anime-card').first().waitFor();
    assert.equal(count, 1);
    await page.evaluate(async () => {
      for (const entry of state.catalogs.values()) entry.savedAt -= 120_001;
      await Promise.all([routeChanged(), routeChanged()]);
    });
    await page.locator('#catalog-results .anime-card').first().waitFor();
    assert.equal(count, 2);
    await page.evaluate(async () => { for (let index = 0; index < 13; index++) await loadCatalog(new URLSearchParams({ search: `query-${index}` })); });
    assert.equal(await page.evaluate(() => state.catalogs.size), 12);
    check('Repeated searches reuse results; expired results refresh once and the cache stays bounded');
  });
  assert.deepEqual(report.errors, []);
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack;
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  report.finishedAt = new Date().toISOString();
  await mkdir(path.join(ROOT, 'verification'), { recursive: true });
  await writeFile(path.join(ROOT, 'verification', 'optimization-browser-report.json'), JSON.stringify(report, null, 2));
}
