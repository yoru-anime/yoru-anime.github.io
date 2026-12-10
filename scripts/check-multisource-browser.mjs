import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildPages } from '../lib/pages.mjs';
import { ROOT } from '../lib/source.mjs';

const site = 'https://yoru-anime.github.io';
const backend = 'https://backend.example';
const directory = await mkdtemp(path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'yoru-multisource-'));
await buildPages({ outputDirectory: directory, deployment: { siteOrigin: site, backendOrigin: backend } });
const home = JSON.parse(await readFile(path.join(ROOT, 'data', 'home.json'), 'utf8'));
const base = { ...home.popular[0], members: [], description: 'Проверка независимого каталога.' };
const dream = { ...base, alias: 'dreamcast-101', provider: 'dreamcast', voice: 'Dream Cast', name: 'Отдельная история Dream Cast', episodes: [1, 2].map(number => ({ number, name: `Серия ${number}`, duration: 1440, sources: {}, available: true })) };
const anidub = { ...base, alias: 'anidub-102', provider: 'anidub', voice: 'AniDUB', name: 'Отдельная история AniDUB', episodes: [1, 2].map(number => ({ number, name: `Серия ${number}`, duration: 1440, sources: {}, available: true })) };
const merged = { ...base, catalogSources: [{ provider: 'anilibria', alias: base.alias }, { provider: 'dreamcast', alias: dream.alias }] };
const items = [merged, { ...dream, catalogSources: [{ provider: 'dreamcast', alias: dream.alias }] }, { ...anidub, catalogSources: [{ provider: 'anidub', alias: anidub.alias }] }];
const report = { checks: [], errors: [], startedAt: new Date().toISOString() };
const requests = [];
const check = name => { report.checks.push(name); console.log(`OK ${name}`); };
let outage = true;
let releaseOutage = false;
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
await context.route(`${site}/**`, async route => {
  const pathname = new URL(route.request().url()).pathname;
  if (pathname === '/vendor/hls.min.js') return route.fulfill({ contentType: 'text/javascript', body: `window.Hls = class { static Events = { ERROR: 'error', MANIFEST_PARSED: 'manifest', FRAG_BUFFERED: 'buffer' }; static ErrorTypes = { NETWORK_ERROR: 'network', MEDIA_ERROR: 'media' }; static isSupported() { return true; } constructor() { this.subtitleTracks = []; } on() {} loadSource(url) { this.url = url; } attachMedia() {} stopLoad() {} destroy() {} };` });
  const file = path.resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!file.startsWith(`${directory}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) return route.fulfill({ status: 404 });
  return route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
});
await context.route(`${backend}/**`, async route => {
  const url = new URL(route.request().url()); requests.push(url.pathname + url.search);
  if (url.pathname === '/account/me') return route.fulfill({ json: { user: null } });
  if (url.pathname === '/data/catalog') {
    const provider = url.searchParams.get('provider');
    return route.fulfill({ json: { items: provider ? items.filter(item => item.provider === provider) : items, total: 65, pages: 3, totalApproximate: true, independent: true, sources: Object.entries({ anilibria: 'AniLibria', dreamcast: 'Dream Cast', anidub: 'AniDUB' }).map(([provider, voice]) => ({ provider, voice, status: outage && provider === 'anilibria' ? 'unreachable' : 'available' })) } });
  }
  if (url.pathname.startsWith('/data/release/')) {
    const alias = url.pathname.split('/').at(-1);
    if (releaseOutage && alias === base.alias) return route.fulfill({ status: 502, json: { error: 'AniLibria временно не отвечает.' } });
    return route.fulfill({ json: alias === anidub.alias ? anidub : alias === dream.alias ? dream : { ...base, episodes: [] } });
  }
  if (url.pathname.startsWith('/data/voices/')) {
    const provider = url.searchParams.get('provider');
    const parts = url.pathname.split('/');
    if (provider) return route.fulfill({ json: { voices: [{ provider, episodes: provider === 'anilibria' ? [2, 3] : [1, 2] }], unavailable: [] } });
    return route.fulfill({ json: { sources: { 720: `/media/${parts[4]}-${parts[5]}` }, sourceUrl: `https://dreamerscast.com/home/release/101-independent` } });
  }
  return route.fulfill({ status: 404 });
});
const page = await context.newPage();
page.on('pageerror', error => report.errors.push(error.message));
const card = alias => page.locator(`#catalog-results .anime-card[data-alias="${alias}"]`);
try {
  await page.goto(`${site}/#/catalog?q=fixture`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => state.catalogSession?.independent);
  assert.equal(await page.locator('#catalog-results .anime-card').count(), 3);
  assert.equal(requests.some(value => /^\/data\/(?:catalog-voices|release|voices)/.test(value)), false);
  assert.equal(await page.evaluate(() => typeof watchMarkup), 'undefined');
  assert.match(await page.locator('#catalog-results .source-notice[role=status]').innerText(), /AniLibria: источник не ответил/);
  check('Independent studio titles appear during an AniLibria outage without background voice or release requests');

  const beforeRetry = requests.filter(value => value.startsWith('/data/catalog?')).length;
  outage = false;
  await page.locator('[data-action=retry-catalog]').click();
  await page.waitForFunction(() => state.catalogSession?.independent && !document.querySelector('[data-action=retry-catalog]'));
  assert.equal(requests.filter(value => value.startsWith('/data/catalog?')).length, beforeRetry + 1);
  await page.locator('select[name=provider]').selectOption('dreamcast');
  await page.waitForFunction(() => state.catalogSession?.options.provider === 'dreamcast');
  assert.equal(await page.locator('#catalog-results .anime-card').count(), 1);
  assert.ok(requests.some(value => value.includes('provider=dreamcast')));
  await page.locator('[data-action=catalog-page][data-page="2"]').click();
  await page.waitForFunction(() => state.catalogSession?.options.page === '2');
  assert.match(page.url(), /q=fixture/); assert.match(page.url(), /provider=dreamcast/);
  check('Retry refreshes failed catalogs and provider pagination keeps the query and requests the studio itself');

  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  }
  await card(dream.alias).locator('.card-name').click();
  await page.locator('#detail-voice-select').waitFor();
  assert.match(await page.locator('#detail-dialog h2').innerText(), /Dream Cast/);
  assert.equal(await page.locator('#detail-dialog .episode-number').count(), 2);
  assert.equal(await page.locator('#detail-dialog .detail-actions [data-action=watch]').isVisible(), true);
  await page.locator('#detail-voice-select option[value=anilibria]:enabled').waitFor({ state: 'attached' });
  await page.locator('#detail-voice-select').selectOption('anilibria');
  assert.deepEqual(await page.locator('#detail-dialog .episode-number').allTextContents(), ['2', '3']);
  await page.locator('#detail-voice-select').selectOption('dreamcast');
  await page.locator('#detail-dialog .episode-number[data-episode="2"]').click();
  await page.waitForFunction(() => state.player?.provider === 'dreamcast' && state.player.hls);
  assert.equal(await page.evaluate(() => state.player.episode.number), 2);
  assert.match(await page.evaluate(() => state.player.hls.url), /\/media\/dreamcast-2$/);
  check('A studio-only release opens its own episode list and resolves Dream Cast playback without direct AniLibria sources');

  await page.locator('#voice-select option[value=anilibria]:enabled').waitFor({ state: 'attached' });
  await page.locator('#voice-select').selectOption('anilibria');
  await page.waitForFunction(() => state.player?.provider === 'anilibria' && state.player.hls?.url.endsWith('/media/anilibria-2'));
  assert.match(page.url(), /voice=anilibria/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => state.player?.provider === 'anilibria' && state.player.hls?.url.endsWith('/media/anilibria-2'));
  await page.locator('[data-action=next-episode]').click();
  await page.waitForFunction(() => state.player?.episode?.number === 3 && state.player.hls?.url.endsWith('/media/anilibria-3'));
  await page.evaluate(() => { const route = parseRoute(); route.params.set('episode', '3'); history.replaceState(null, '', `#${route.pathname}?${route.params}`); });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => state.player?.episode?.number === 3 && state.player.hls?.url.endsWith('/media/anilibria-3'));
  check('An alternative studio can add episodes absent from the original list; switching and reload preserve the studio');

  await page.evaluate(() => navigate('/catalog?q=fixture'));
  await card(merged.alias).locator('.catalog-voice-select').selectOption('dreamcast');
  await card(merged.alias).locator('.catalog-watch').click();
  await page.waitForFunction(() => state.player?.release.alias === 'dreamcast-101' && state.player.hls);
  await page.evaluate(() => navigate('/catalog?q=fixture&provider=anidub'));
  await card(anidub.alias).locator('.catalog-watch').click();
  await page.waitForFunction(() => state.player?.release.alias === 'anidub-102' && state.player.provider === 'anidub' && state.player.hls);
  assert.equal(requests.some(value => value === '/data/release/anidub-102'), true);
  assert.deepEqual(report.errors, []);
  check('Merged cards route to the chosen studio identity, and native AniDUB aliases are playable rather than treated as removed links');

  releaseOutage = true;
  await page.evaluate(() => state.releases.clear());
  await page.evaluate(alias => navigate(`/anime/${alias}`), base.alias);
  await page.locator('#detail-dialog [data-action=find-anime]').click();
  await page.waitForFunction(() => state.view === 'catalog' && state.catalogSession?.independent && !document.querySelector('#detail-dialog').open);
  assert.equal(await page.evaluate(() => parseRoute().params.get('q')), base.name);
  await page.evaluate(alias => navigate(`/watch/${alias}?episode=1`), base.alias);
  await page.locator('#main [data-action=find-anime]').click();
  await page.waitForFunction(() => state.view === 'catalog' && state.catalogSession?.independent);
  assert.equal(await page.evaluate(() => parseRoute().params.get('q')), base.name);
  assert.deepEqual(report.errors, []);
  check('Failed home and saved release links offer independent studio search from both details and playback');
  report.success = true;
} catch (error) { report.success = false; report.error = error.stack; console.error(error); process.exitCode = 1; }
finally {
  await mkdir(path.join(ROOT, 'verification'), { recursive: true });
  await page.screenshot({ path: path.join(ROOT, 'verification', 'multisource-browser.png'), fullPage: true }).catch(() => {});
  await browser.close(); report.finishedAt = new Date().toISOString();
  await writeFile(path.join(ROOT, 'verification', 'multisource-browser-report.json'), JSON.stringify(report, null, 2));
}
