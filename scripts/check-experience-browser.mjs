import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildPages } from '../lib/pages.mjs';
import { ROOT } from '../lib/source.mjs';

const site = 'https://yoru-anime.github.io';
const backend = 'https://backend.example';
const directory = await mkdtemp(path.join(process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : os.tmpdir(), 'yoru-experience-'));
await buildPages({ outputDirectory: directory, deployment: { siteOrigin: site, backendOrigin: backend } });
const home = JSON.parse(await readFile(path.join(ROOT, 'data', 'home.json'), 'utf8'));
const release = { ...home.popular[0], members: [], episodes: [{ number: 1, name: 'Первая серия', duration: 1440, sources: { 480: '/media/fixture-480', 720: '/media/fixture-720' } }] };
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const report = { startedAt: new Date().toISOString(), checks: [], errors: [] };
const check = name => { report.checks.push(name); console.log(`OK ${name}`); };
const gate = () => { let release; const ready = new Promise(resolve => { release = resolve; }); return { ready, release }; };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const fakeHls = `window.Hls = class {
  static Events = { ERROR: 'error', MANIFEST_PARSED: 'manifest', FRAG_BUFFERED: 'buffer' };
  static ErrorTypes = { NETWORK_ERROR: 'network', MEDIA_ERROR: 'media' };
  static isSupported() { return true; }
  constructor() { this.events = {}; this.subtitleTracks = []; }
  on(name, callback) { this.events[name] = callback; }
  loadSource(url) { this.url = url; }
  attachMedia() {} stopLoad() {} startLoad() {} recoverMediaError() {} destroy() {}
};`;

async function scenario(run, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ...options });
  await context.route(`${site}/**`, async route => {
    const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
    if (pathname === '/vendor/hls.min.js') return route.fulfill({ body: fakeHls, contentType: 'text/javascript' });
    const file = path.resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!file.startsWith(`${directory}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) return route.fulfill({ status: 404 });
    await route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
  });
  await context.route(`${backend}/**`, async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/account/me') return route.fulfill({ json: { user: null } });
    if (url.pathname.startsWith('/data/release/')) return route.fulfill({ json: release });
    if (url.pathname.startsWith('/data/voices/')) {
      const provider = url.searchParams.get('provider');
      if (provider) return route.fulfill({ json: { voices: [{ provider, episodes: [1] }], unavailable: [] } });
      return route.fulfill({ json: { sources: release.episodes[0].sources, sourceUrl: 'https://dreamerscast.com' } });
    }
    return route.fulfill({ status: 404 });
  });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  try { await run(page, context); } finally { await context.close(); }
}

try {
  await scenario(async page => {
    const slow = gate();
    await page.route('**/data/voices/*?provider=anidub*', async route => { await slow.ready; await route.fallback(); });
    await page.goto(`${site}/#/watch/${release.alias}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => state.player?.voices?.voices.some(item => item.provider === 'dreamcast'));
    assert.equal(await page.locator('#voice-select option[value=dreamcast]').isEnabled(), true);
    assert.equal(await page.locator('#voice-select option[value=anidub]').isDisabled(), true);
    assert.equal(await page.locator('#voice-select option[value=studioband]').count(), 0);
    assert.equal(await page.locator('#voice-status').evaluate(element => element.classList.contains('is-checking')), true);
    slow.release();
    await page.waitForFunction(() => state.player.voices.pending.length === 0);
    assert.equal(await page.locator('#voice-select option[value=anidub]').isEnabled(), true);
    check('Slow studio discovery does not delay the other studios or initial playback setup');

    let lookups = 0;
    await page.route(`**/data/voices/${release.alias}/dreamcast/1`, async route => {
      if (++lookups === 1) return route.fulfill({ status: 502, json: { error: 'temporary upstream failure' } });
      await route.fallback();
    });
    await page.locator('#voice-select').selectOption('dreamcast');
    await page.waitForFunction(() => state.player?.provider === 'dreamcast' && state.player.hls);
    assert.equal(lookups, 2);
    assert.equal(await page.evaluate(() => state.settings.voice), 'dreamcast');
    check('An intermittent episode lookup retries and keeps the selected studio');

    await page.evaluate(() => state.player.hls.events.error(null, { fatal: true, type: Hls.ErrorTypes.NETWORK_ERROR, details: 'manifestLoadTimeOut' }));
    await page.waitForFunction(() => state.player.sourceRefreshed && state.player.hls);
    assert.equal(lookups, 3);
    assert.equal(await page.evaluate(() => state.player.provider), 'dreamcast');
    check('A failed initial playlist resolves a fresh URL instead of resuming an unopened manifest');

    await page.locator('#voice-select').selectOption('anilibria');
    await page.waitForFunction(() => state.player?.provider === 'anilibria' && state.player.hls);
    let refreshes = 0;
    await page.route('**/data/release/*?refresh=1', async route => { refreshes++; await route.fallback(); });
    await page.evaluate(() => {
      state.player.playback = { resume: 90, playing: false };
      state.player.hls.events.error(null, { fatal: true, type: Hls.ErrorTypes.NETWORK_ERROR, response: { code: 403 } });
    });
    await page.waitForFunction(() => state.player.sourceRefreshed && state.player.hls);
    assert.equal(refreshes, 1);
    assert.equal(await page.evaluate(() => state.player.playback.resume), 90);
    assert.equal(await page.evaluate(() => state.player.playback.playing), false);
    await page.evaluate(() => state.player.hls.events.error(null, { fatal: true, type: Hls.ErrorTypes.NETWORK_ERROR, response: { code: 403 } }));
    await page.locator('[data-action="retry-video"]').waitFor();
    assert.equal(refreshes, 1);
    check('An expired media URL refreshes once, preserves paused position and avoids a recovery loop');
  });

  await scenario(async page => {
    const blocked = gate();
    await page.route('**/account/me', async route => { await blocked.ready; await route.fulfill({ json: { user: { id: 'late-account', username: 'Late Account' }, library: { favorites: [], history: {} } } }); });
    await page.goto(`${site}/#/watch/${release.alias}`, { waitUntil: 'domcontentloaded' });
    await page.locator('#anime-video').waitFor({ timeout: 7000 });
    assert.equal(await page.evaluate(() => state.account.user), null);
    assert.equal(await page.evaluate(() => state.account.initializing), null);
    blocked.release();
    await page.waitForFunction(() => state.player?.hls);
    assert.equal(await page.evaluate(() => state.account.user), null);
    assert.equal(await page.locator('#anime-video').count(), 1);
    check('A stalled account lookup opens guest playback within four seconds and a late response cannot switch identities');
  });

  await scenario(async page => {
    const stale = { ...release, voiceContext: 'expired-context', voiceContextExpiresAt: Date.now() - 1000 };
    let refreshes = 0;
    await page.route('**/data/release/*', route => {
      const fresh = new URL(route.request().url()).searchParams.get('refresh') === '1';
      if (fresh) refreshes++;
      return route.fulfill({ json: fresh ? { ...release, voiceContext: 'renewed-context', voiceContextExpiresAt: Date.now() + 3600000 } : stale });
    });
    const contexts = [];
    await page.route('**/data/voices/**', async route => {
      contexts.push(new URL(route.request().url()).searchParams.get('context'));
      await route.fallback();
    });
    await page.goto(`${site}/#/watch/${release.alias}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => state.player?.voices?.pending.length === 0);
    assert.equal(refreshes, 1);
    assert.deepEqual(contexts, ['renewed-context', 'renewed-context']);
    assert.equal(await page.evaluate(() => summary(state.player.release).voiceContext), undefined);
    check('Expired voice identity renews once for parallel studios and never enters saved account history');
  });

  await scenario(async (page, context) => {
    await context.addInitScript(() => {
      window.orientationProbe = { locks: [], unlocks: 0, reject: false };
      Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 1 });
      Object.defineProperty(screen.orientation, 'lock', { configurable: true, value: async value => {
        orientationProbe.locks.push(value);
        if (orientationProbe.reject) throw new DOMException('Not supported', 'NotSupportedError');
        if (orientationProbe.pending) await orientationProbe.pending;
      } });
      Object.defineProperty(screen.orientation, 'unlock', { configurable: true, value: () => { orientationProbe.unlocks++; } });
    });
    await page.goto(`${site}/#/watch/${release.alias}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => state.player?.hls);
    await page.evaluate(() => hidePlayerStatus());
    await page.locator('#fullscreen-toggle').click();
    await page.waitForFunction(() => document.fullscreenElement && orientationProbe.locks.length === 1);
    assert.deepEqual(await page.evaluate(() => orientationProbe.locks), ['landscape']);
    assert.equal(await page.locator('#fullscreen-toggle').getAttribute('aria-label'), 'Выйти из полного экрана');
    await page.locator('#fullscreen-toggle').click();
    await page.waitForFunction(() => !document.fullscreenElement && orientationProbe.unlocks === 1);
    assert.equal(await page.locator('.player-frame').evaluate(frame => frame.classList.contains('fullscreen-portrait')), false);
    check('Fullscreen requests landscape on touch devices and releases the orientation lock on exit');

    await page.evaluate(() => { orientationProbe.reject = true; });
    await page.locator('#fullscreen-toggle').click();
    await page.waitForFunction(() => document.fullscreenElement && orientationProbe.locks.length === 2);
    await page.waitForFunction(() => document.querySelector('.player-frame').classList.contains('fullscreen-portrait'));
    const canvas = await page.locator('.player-viewport').evaluate(element => ({ width: element.clientWidth, height: element.clientHeight, bounds: element.getBoundingClientRect().toJSON() }));
    assert.ok(canvas.width > canvas.height && Math.abs(canvas.bounds.width - 390) < 1 && Math.abs(canvas.bounds.height - 844) < 1, JSON.stringify(canvas));
    const video = await page.locator('#anime-video').boundingBox();
    assert.ok(Math.abs(video.width - 390) < 1 && Math.abs(video.height - 844) < 1);
    await page.locator('[data-action="subtitle-menu"]').click();
    assert.equal(await page.locator('#subtitle-menu').isVisible(), true);
    await page.locator('[data-action="player-settings"]').click();
    assert.equal(await page.locator('#subtitle-menu').isVisible(), false);
    assert.equal(await page.locator('#player-settings').isVisible(), true);
    await page.screenshot({ path: path.join(ROOT, 'verification', 'landscape-settings.png') });
    await page.locator('#fullscreen-quality').selectOption('480');
    await page.waitForFunction(() => state.player.hls?.url.endsWith('fixture-480'));
    assert.equal(await page.locator('#quality-select').inputValue(), '480');
    assert.equal(await page.locator('#player-settings').isVisible(), false);
    await page.evaluate(() => hidePlayerStatus());
    await page.waitForFunction(() => state.player.voices.pending.length === 0);
    await page.locator('[data-action="player-settings"]').click();
    await page.locator('#fullscreen-voice').selectOption('dreamcast');
    await page.waitForFunction(() => state.player.provider === 'dreamcast' && state.player.hls);
    assert.equal(await page.locator('#voice-select').inputValue(), 'dreamcast');
    assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), true);
    await page.evaluate(() => hidePlayerStatus());
    check('Quality and studio settings work inside the rotated fullscreen player');
    await page.screenshot({ path: path.join(ROOT, 'verification', 'landscape-fallback.png') });
    await page.locator('#fullscreen-toggle').click();
    await page.waitForFunction(() => !document.fullscreenElement);
    assert.equal(await page.evaluate(() => orientationProbe.unlocks), 1, 'A rejected lock must not release another owner’s orientation lock');
    check('When Orientation Lock is rejected, video and interactive controls rotate within fullscreen');

    await page.evaluate(() => {
      orientationProbe.reject = false;
      orientationProbe.pending = new Promise(resolve => { orientationProbe.resolve = resolve; });
    });
    await page.locator('#fullscreen-toggle').click();
    await page.waitForFunction(() => document.fullscreenElement && orientationProbe.locks.length === 3);
    await page.evaluate(() => navigate('/'));
    await page.waitForFunction(() => !state.player && !document.fullscreenElement);
    const released = await page.evaluate(() => orientationProbe.unlocks);
    await page.evaluate(() => orientationProbe.resolve());
    await page.waitForFunction(released => orientationProbe.unlocks > released, released);
    assert.equal(await page.locator('.hero-garland').count(), 1);
    check('Leaving the player exits fullscreen and returns to a single decorative garland');
  }, { viewport: { width: 390, height: 844 } });

  await scenario(async page => {
    await page.goto(site, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.documentElement.dataset.appReady === 'true');
    await page.locator('.hero-garland').evaluate(image => image.decode());
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const garland = await page.locator('.hero-garland').boundingBox();
      const hero = await page.locator('.hero').boundingBox();
      assert.ok(garland.x >= hero.x && garland.x + garland.width <= hero.x + hero.width && garland.y >= hero.y && garland.y < hero.y + 10, `Garland shifted outside the banner at ${width}px`);
      if (width === 390 || width === 1440) await page.screenshot({ path: path.join(ROOT, 'verification', `neon-home-${width}.png`), fullPage: true, animations: 'disabled' });
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.locator('.hero-garland').evaluate(element => getComputedStyle(element).animationName), 'none');
    assert.equal(await page.locator('.anime-card').first().evaluate(element => getComputedStyle(element).animationName), 'none');
    check('Neon and garland layouts fit 320–1440px and respect reduced motion');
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
  await writeFile(path.join(ROOT, 'verification', 'experience-browser-report.json'), JSON.stringify(report, null, 2));
}
