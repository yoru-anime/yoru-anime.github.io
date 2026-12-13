import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildPages } from '../lib/pages.mjs';
import { ROOT } from '../lib/source.mjs';

const site = 'https://yoru-anime.github.io';
const backend = 'https://backend.example';
const directory = await mkdtemp(path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'yoru-catalog-voices-'));
await mkdir(path.join(ROOT, 'verification'), { recursive: true });
await buildPages({ outputDirectory: directory, deployment: { siteOrigin: site, backendOrigin: backend } });
const home = JSON.parse(await readFile(path.join(ROOT, 'data', 'home.json'), 'utf8'));
const items = home.popular.slice(0, 3);
const release = { ...items[0], members: [], episodes: [{ number: 1, name: 'Первая серия', duration: 1440, sources: { 480: '/media/test-480', 720: '/media/test-720' } }] };
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = name => { report.checks.push(name); console.log(`OK ${name}`); };
const gate = () => { let release; const ready = new Promise(resolve => { release = resolve; }); return { ready, release }; };
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
const requests = [];
let slowAniDUB = gate(), slowDream = null, retryFailure = true;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
await context.route(`${site}/**`, async route => {
  const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
  if (pathname === '/vendor/hls.min.js') return route.fulfill({ contentType: 'text/javascript', body: `window.Hls = class { static Events = { ERROR: 'error', MANIFEST_PARSED: 'manifest', FRAG_BUFFERED: 'buffer' }; static ErrorTypes = { NETWORK_ERROR: 'network', MEDIA_ERROR: 'media' }; static isSupported() { return true; } constructor() { this.subtitleTracks = []; } on() {} loadSource(url) { this.url = url; } attachMedia() {} stopLoad() {} destroy() {} };` });
  const file = path.resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!file.startsWith(`${directory}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) return route.fulfill({ status: 404 });
  return route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
});
await context.route(`${backend}/**`, async route => {
  const url = new URL(route.request().url());
  requests.push(url.pathname);
  if (url.pathname === '/account/me') return route.fulfill({ json: { user: null } });
  if (url.pathname === '/data/catalog') return route.fulfill({ json: { items, total: 63, pages: 3, pageSize: 30 } });
  if (url.pathname === '/data/catalog-voices') {
    const provider = url.searchParams.get('provider');
    if (provider === 'anidub') await slowAniDUB?.ready;
    if (provider === 'dreamcast') await slowDream?.ready;
    return route.fulfill({ json: { items: url.searchParams.getAll('alias').map(alias => {
      if (url.searchParams.get('search') === 'missing') return { alias, voices: [], unavailable: [{ provider, reason: 'not-found' }] };
      if (provider === 'dreamcast' && alias === items[1].alias) return { alias, voices: [], unavailable: [{ provider, reason: 'not-found' }] };
      if (provider === 'anidub' && alias === items[2].alias && retryFailure) return { alias, voices: [], unavailable: [{ provider, reason: 'unreachable' }] };
      return { alias, voices: [{ provider, episodes: [1] }], unavailable: [] };
    }) } });
  }
  if (url.pathname.startsWith('/data/release/')) return route.fulfill({ json: release });
  if (url.pathname.startsWith('/data/voices/')) {
    const provider = url.searchParams.get('provider');
    return route.fulfill({ json: provider ? { voices: [{ provider, episodes: [1] }], unavailable: [] } : { sources: release.episodes[0].sources, sourceUrl: 'https://dreamerscast.com' } });
  }
  return route.fulfill({ status: 404 });
});
const page = await context.newPage();
page.on('pageerror', error => report.errors.push(error.message));
const card = alias => page.locator(`#catalog-results .anime-card[data-alias="${alias}"]`);
try {
  await page.goto(`${site}/#/catalog?q=fixture`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.dataset.appReady === 'true');
  await card(items[0].alias).locator('.catalog-voice-select option[value=dreamcast]:enabled').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#catalog-results .anime-card:visible').count(), 3);
  assert.equal(await card(items[0].alias).locator('option[value=anidub]').isDisabled(), true);
  assert.equal(requests.some(value => value.startsWith('/data/release/')), false);
  assert.equal(await page.evaluate(() => typeof watchMarkup), 'undefined');
  check('Catalog cards appear without player scripts or release fetches; Dream Cast is selectable while AniDUB is slow');

  await page.locator('select[name=provider]').selectOption('dreamcast');
  await page.waitForURL('**/catalog?provider=dreamcast*');
  await page.waitForFunction(() => state.catalogSession?.options.provider === 'dreamcast');
  assert.equal(new URL(page.url().split('#')[1], site).searchParams.get('q'), 'fixture');
  assert.equal(await card(items[1].alias).isHidden(), true);
  assert.equal(await card(items[0].alias).locator('.catalog-voice-select').inputValue(), 'dreamcast');
  assert.match(await page.locator('#catalog-voice-status').innerText(), /найдено 2/);
  slowAniDUB.release(); slowAniDUB = null;
  await card(items[0].alias).locator('option[value=anidub]:enabled').waitFor({ state: 'attached' });
  check('The studio filter hides missing matches, preserves the query and selects Dream Cast on matching cards');

  await page.locator('select[name=provider]').selectOption('anidub');
  await page.waitForFunction(() => state.catalogSession?.options.provider === 'anidub');
  assert.equal(await card(items[2].alias).isVisible(), true);
  assert.equal(await card(items[2].alias).locator('.catalog-watch').isDisabled(), true);
  await page.clock.install();
  await page.clock.fastForward(16_000);
  await page.evaluate(() => paintCatalogVoices(state.catalogSession));
  assert.match(await card(items[2].alias).locator('option[value=anidub]').innerText(), /нет ответа/);
  retryFailure = false;
  await page.locator('[data-action=retry-catalog-voices]').click();
  await card(items[2].alias).locator('option[value=anidub]:enabled').waitFor({ state: 'attached' });
  assert.equal(await card(items[2].alias).locator('.catalog-watch').isEnabled(), true);
  check('Temporary provider failures remain visible and a retry restores the source instead of reporting a missing match');

  await page.evaluate(() => { state.catalogVoiceStatuses.clear(); navigate('/catalog?q=missing&provider=dreamcast'); });
  await page.locator('#catalog-voice-empty').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#catalog-results .anime-card:visible').count(), 0);
  await page.locator('[data-action=catalog-page][data-page="2"]').click();
  await page.waitForFunction(() => state.catalogSession?.options.page === '2');
  assert.match(page.url(), /provider=dreamcast/);
  assert.match(page.url(), /q=missing/);
  check('No-match results explain the current-page filter and pagination retains the selected studio and search');

  await page.evaluate(() => { state.catalogVoiceStatuses.clear(); navigate('/catalog?q=fixture&provider=dreamcast'); });
  await card(items[0].alias).locator('option[value=dreamcast]:enabled').waitFor({ state: 'attached' });

  await page.locator('select[name=provider]').selectOption('dreamcast');
  await page.waitForFunction(() => state.catalogSession?.options.provider === 'dreamcast');
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Catalog overflows at ${width}`);
  }
  await page.screenshot({ path: path.join(ROOT, 'verification', 'catalog-voices-desktop.png'), fullPage: true, animations: 'disabled' });
  await page.evaluate(release => { state.library.history[release.alias] = { release: { ...release, provider: 'anilibria' }, episode: 1, position: 21, completed: false }; }, items[0]);
  await card(items[0].alias).locator('.catalog-watch').click();
  await page.waitForFunction(() => state.player?.provider === 'dreamcast' && state.player.hls);
  assert.match(page.url(), /voice=dreamcast/);
  assert.equal(await page.evaluate(() => state.player.playback.resume), 21);
  check('Starting from a catalog card carries the chosen studio over saved AniLibria history and preserves the episode position');

  await page.locator('#voice-select option[value=anidub]:enabled').waitFor({ state: 'attached' });
  await page.locator('#voice-select').selectOption('anidub');
  await page.waitForFunction(() => parseRoute().params.get('voice') === 'anidub' && state.player.provider === 'anidub');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof state !== 'undefined' && state.player?.provider === 'anidub' && state.player.hls);
  check('Switching studio in the player updates the catalog voice URL so reload keeps the latest choice');

  await page.evaluate(() => navigate('/catalog?q=fixture'));
  await card(items[0].alias).locator('.card-name').click();
  await page.locator('#detail-voice-select').waitFor();
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
    assert.equal(await page.locator('#detail-dialog').evaluate(dialog => dialog.scrollWidth > dialog.clientWidth + 1), false, `Details overflow at ${width}`);
    if (width === 390) await page.screenshot({ path: path.join(ROOT, 'verification', 'catalog-voices-details-mobile.png'), fullPage: true, animations: 'disabled' });
  }
  await page.locator('#detail-voice-select').selectOption('anidub');
  await page.locator('#detail-dialog .detail-actions [data-action=watch]').click();
  await page.waitForFunction(() => state.player?.provider === 'anidub' && state.player.hls);
  check('The anime details allow choosing AniDUB before playback and carry that choice to the player');

  await page.evaluate(() => {
    state.catalogVoiceStatuses.clear();
    navigate('/catalog?q=slow');
  });
  slowDream = gate();
  await page.locator('#catalog-results .anime-card').first().waitFor();
  await page.evaluate(() => navigate('/'));
  await page.locator('#hero-title').waitFor();
  slowDream.release(); slowDream = null;
  await page.waitForFunction(() => state.view === 'home' && !state.catalogSession);
  assert.equal(await page.locator('.catalog-voice-select').count(), 0);
  assert.deepEqual(report.errors, []);
  check('Leaving the catalog cancels checks, keeps the home view intact and produces no JavaScript errors');
  report.success = true;
} catch (error) {
  report.success = false; report.error = error.stack; console.error(error); process.exitCode = 1;
  await page.screenshot({ path: path.join(ROOT, 'verification', 'catalog-voices-failure.png'), fullPage: true }).catch(() => {});
} finally {
  slowAniDUB?.release(); slowDream?.release();
  await browser.close(); report.finishedAt = new Date().toISOString();
  await mkdir(path.join(ROOT, 'verification'), { recursive: true });
  await writeFile(path.join(ROOT, 'verification', 'catalog-voices-browser-report.json'), JSON.stringify(report, null, 2));
}
