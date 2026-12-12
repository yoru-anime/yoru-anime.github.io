import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildPages } from '../lib/pages.mjs';
import { ROOT } from '../lib/source.mjs';

const site = 'https://yoru-anime.github.io';
const backend = 'https://backend.example';
const directory = await mkdtemp(path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'yoru-opening-'));
await mkdir(path.join(ROOT, 'verification'), { recursive: true });
await buildPages({ outputDirectory: directory, deployment: { siteOrigin: site, backendOrigin: backend } });
const home = JSON.parse(await readFile(path.join(ROOT, 'data', 'home.json'), 'utf8'));
const opening = { startAt: 42, endAt: 132 };
const ending = { startAt: 1300, endAt: 1390 };
const sources = { 480: '/media/fixture-480', 720: '/media/fixture-720' };
const release = { ...home.popular[0], age: '16+', ageConfirmationRequired: false, provider: 'anilibria', members: [], episodes: [
  { number: 1, name: 'С разметкой', duration: 1440, sources, opening, ending },
  { number: 2, name: 'Без разметки', duration: 1440, sources },
  { number: 3, name: 'Неточные данные', duration: 1440, sources, opening: { startAt: 0, endAt: 0 } },
] };
const native = { ...release, alias: 'dreamcast-101', provider: 'dreamcast', voice: 'Dream Cast', episodes: release.episodes.map(episode => ({ ...episode, sources: {}, opening: null, ending: null, available: true })) };
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = name => { report.checks.push(name); console.log(`OK ${name}`); };
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };

async function scenario(run, viewport = { width: 1440, height: 1000 }) {
  const context = await browser.newContext({ viewport, locale: 'ru-RU' });
  await context.route(`${site}/**`, async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/vendor/hls.min.js') return route.fulfill({ contentType: 'text/javascript', body: `window.Hls = class {
      static Events = { ERROR: 'error', MANIFEST_PARSED: 'manifest', FRAG_BUFFERED: 'buffer' };
      static ErrorTypes = { NETWORK_ERROR: 'network', MEDIA_ERROR: 'media' };
      static isSupported() { return true; }
      constructor() { this.subtitleTracks = []; }
      on() {} loadSource(url) { this.url = url; } attachMedia() {} stopLoad() {} destroy() {}
    };` });
    const file = path.resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!file.startsWith(`${directory}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) return route.fulfill({ status: 404 });
    return route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
  });
  await context.route(`${backend}/**`, async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/account/me') return route.fulfill({ json: { user: null } });
    if (url.pathname.startsWith('/data/release/')) return route.fulfill({ json: url.pathname.endsWith(native.alias) ? native : release });
    if (url.pathname.startsWith('/data/voices/')) {
      const provider = url.searchParams.get('provider');
      if (provider) return route.fulfill({ json: { voices: [{ provider, episodes: [1, 2, 3] }], unavailable: [] } });
      const [, , , , selected, number] = url.pathname.split('/');
      return route.fulfill({ json: { provider: selected, sources, sourceUrl: 'https://dreamerscast.com', opening: selected === 'anilibria' && number === '1' ? opening : null, ending: selected === 'anilibria' && number === '1' ? ending : null } });
    }
    if (url.pathname.startsWith('/data/analysis/')) return route.fulfill({ json: { status: 'unavailable' } });
    return route.fulfill({ status: 404 });
  });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  try { await run(page); } finally { await context.close(); }
}

const ready = (page, provider, number = 1) => page.waitForFunction(({ provider, number }) => typeof state !== 'undefined' && state.player?.provider === provider && state.player.episode?.number === number && state.player.hls && !state.player.voices?.pending?.length, { provider, number });
async function clock(page, position, event = 'timeupdate', duration = 1440) {
  await page.evaluate(({ position, event, duration }) => {
    const video = state.player.video;
    Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => position, set: value => { position = value; } });
    if (event !== 'canplay') state.player.loading = false;
    video.dispatchEvent(new Event(event));
    hidePlayerStatus();
  }, { position, event, duration });
}

try {
  await scenario(async page => {
    await page.goto(`${site}/#/watch/${release.alias}?voice=anilibria`, { waitUntil: 'domcontentloaded' });
    await ready(page, 'anilibria');
    const button = page.locator('[data-action=skip-opening]');
    assert.equal(await button.isVisible(), false);
    await clock(page, 20, 'canplay');
    assert.equal(await button.isVisible(), false);
    await clock(page, 62);
    assert.equal(await button.innerText(), 'Пропустить опенинг');
    await button.click();
    assert.equal(await page.evaluate(() => state.player.video.currentTime), 132);
    assert.equal(await button.isVisible(), false);
    await clock(page, 62);
    assert.equal(await button.isVisible(), true);
    check('Marked openings show only in their interval, seek exactly to the end and reappear after seeking back');

    await page.locator('#voice-select').selectOption('dreamcast');
    await ready(page, 'dreamcast');
    assert.equal(await button.isVisible(), false);
    await clock(page, 62, 'canplay');
    assert.equal(await page.evaluate(() => state.player.episode.opening), null);
    assert.equal(await button.isVisible(), false);
    assert.equal(await page.evaluate(() => state.player.video.currentTime), 62);
    check('Dream Cast without markers has no arbitrary skip and does not borrow AniLibria timing');

    await page.locator('#voice-select').selectOption('anidub');
    await ready(page, 'anidub');
    await clock(page, 48, 'canplay');
    assert.equal(await button.isVisible(), false);
    await page.locator('#quality-select').selectOption('480');
    assert.equal(await button.isVisible(), false);
    await clock(page, 138, 'canplay');
    assert.equal(await button.isVisible(), false);
    await clock(page, 1400);
    assert.equal(await button.isVisible(), false);
    check('AniDUB without markers stays without a skip after changing quality or seeking');

    await page.locator('#voice-select').selectOption('anilibria');
    await ready(page, 'anilibria');
    await clock(page, 62, 'canplay');
    assert.equal(await button.innerText(), 'Пропустить опенинг');
    await button.click();
    assert.equal(await page.evaluate(() => state.player.video.currentTime), 132);
    await clock(page, 1320);
    assert.equal(await button.innerText(), 'Пропустить эндинг');
    await button.click();
    assert.equal(await page.evaluate(() => state.player.video.currentTime), ending.endAt);
    check('Ending skips exactly to its own end and preserves any scene after the credits');
    await page.locator('[data-action=next-episode]').click();
    await ready(page, 'anilibria', 2);
    await clock(page, 0, 'canplay');
    assert.equal(await button.isVisible(), false);
    await page.locator('[data-action=next-episode]').click();
    await ready(page, 'anilibria', 3);
    await clock(page, 50, 'canplay');
    assert.equal(await button.isVisible(), false);
    check('Returning to AniLibria restores exact markers; missing and zero-length markers never offer an invented interval');
  });

  await scenario(async page => {
    await page.goto(`${site}/#/watch/${native.alias}?voice=dreamcast`, { waitUntil: 'domcontentloaded' });
    await ready(page, 'dreamcast');
    const button = page.locator('[data-action=skip-opening]');
    await clock(page, 62, 'canplay');
    assert.equal(await button.isVisible(), false);
    await page.locator('#voice-select').selectOption('anilibria');
    await ready(page, 'anilibria');
    assert.deepEqual(await page.evaluate(() => state.player.episode.opening), opening);
    assert.deepEqual(await page.evaluate(() => state.player.episode.ending), ending);
    await clock(page, 62, 'canplay');
    assert.equal(await button.innerText(), 'Пропустить опенинг');
    await button.click();
    assert.equal(await page.evaluate(() => state.player.video.currentTime), 132);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready(page, 'anilibria');
    await clock(page, 62, 'canplay');
    assert.equal(await button.innerText(), 'Пропустить опенинг');
    check('AniLibria markers resolved from a native Dream Cast release survive switching and a full reload');

    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 1000 });
      const box = await button.boundingBox();
      assert.ok(box.width >= 44 && box.height >= 32);
      assert.equal(await button.evaluate(element => {
        const box = element.getBoundingClientRect(), frame = element.closest('.player-viewport').getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return box.left >= frame.left && box.right <= frame.right && box.top >= frame.top && box.bottom <= frame.bottom && element.contains(top);
      }), true, `Skip button is covered or outside the player at ${width}px`);
    }
    await page.screenshot({ path: path.join(ROOT, 'verification', 'opening-button.png'), animations: 'disabled' });
    check('The skip button stays inside the player and clickable at 320–1440px');
  }, { width: 390, height: 844 });
  assert.deepEqual(report.errors, []);
  report.success = true;
} catch (error) {
  report.success = false; report.error = error.stack; console.error(error); process.exitCode = 1;
} finally {
  await browser.close(); report.finishedAt = new Date().toISOString();
  await mkdir(path.join(ROOT, 'verification'), { recursive: true });
  await writeFile(path.join(ROOT, 'verification', 'opening-browser-report.json'), JSON.stringify(report, null, 2));
}
