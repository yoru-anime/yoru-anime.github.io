import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';

const base = process.env.SITE_URL || 'https://127.0.0.1:4174';
const output = path.join(ROOT, 'verification');
await mkdir(output, { recursive: true });
const report = { startedAt: new Date().toISOString(), checks: [], browserErrors: [], consoleErrors: [] };
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, locale: 'ru-RU' });
const page = await context.newPage();
page.on('pageerror', error => report.browserErrors.push(error.message));
page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`OK ${name}`); };
const ready = () => page.waitForFunction(() => typeof state !== 'undefined' && state.view === 'home' && !state.account.initializing);
const fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
const screenshot = options => page.screenshot({ animations: 'disabled', ...options });

try {
  // The first screen must still exist when every subsequent asset is unavailable.
  const offlineContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const offline = await offlineContext.newPage();
  await offline.route('**/*', route => route.request().isNavigationRequest() ? route.continue() : route.abort('connectionreset'));
  await offline.goto(base, { waitUntil: 'domcontentloaded' });
  await offline.locator('.startup-notice.failed').waitFor();
  assert.equal(await offline.locator('#hero-title').isVisible(), true);
  assert.equal(await offline.locator('.anime-card').count(), 6);
  assert.equal(await offline.locator('.spinner').count(), 0);
  assert.equal(await offline.locator('#profile-button').isDisabled(), true);
  assert.equal(await offline.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(17, 17, 22)');
  await offline.screenshot({ path: path.join(output, 'mobile-offline-shell.png'), animations: 'disabled' });
  await offlineContext.close();
  check('Styled first screen survives blocked scripts, fonts, images and JSON');

  const initialRequests = [];
  page.on('request', request => initialRequests.push(new URL(request.url()).pathname));
  await page.goto(base, { waitUntil: 'networkidle' });
  await ready();
  assert.equal(initialRequests.includes('/data/home'), false);
  assert.equal(initialRequests.includes('/vendor/hls.min.js'), false);
  assert.equal(initialRequests.some(value => value.endsWith('.css') || value.endsWith('.ttf')), false);
  assert.ok(initialRequests.includes('/assets/frieren-mobile.webp'));
  assert.equal(initialRequests.includes('/assets/frieren-hero.webp'), false);
  check('Mobile boot uses embedded catalog and mobile image, without CSS, TTF or HLS requests');

  const slowContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const slowPage = await slowContext.newPage();
  let allowApplication;
  const application = new Promise(resolve => { allowApplication = resolve; });
  await slowPage.route('**/application.js', async route => { await application; await route.continue(); });
  await slowPage.goto(base, { waitUntil: 'domcontentloaded' });
  assert.equal(await slowPage.locator('#hero-title').isVisible(), true);
  assert.equal(await slowPage.locator('#profile-button').isDisabled(), true);
  assert.equal(await slowPage.locator('#global-search').isDisabled(), true);
  allowApplication();
  await slowPage.locator('#profile-button').click();
  await slowPage.locator('#account-dialog[open]').waitFor();
  await slowContext.close();
  check('Delayed application keeps controls disabled until their handlers are ready');

  for (const width of [320, 360, 375, 390, 430, 540, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await fits();
    if (width <= 760) {
      const targetSizes = await page.locator('.hero .button, .profile-button, .mobile-nav a, .card-bookmark').evaluateAll(elements => elements.filter(element => element.getBoundingClientRect().width).map(element => ({ w: element.getBoundingClientRect().width, h: element.getBoundingClientRect().height })));
      assert.ok(targetSizes.every(size => size.w >= 44 && size.h >= 44), JSON.stringify({ width, targetSizes }));
    }
  }
  for (const size of [{ width: 844, height: 390 }, { width: 667, height: 375 }]) {
    await page.setViewportSize(size);
    await fits();
    assert.equal(await page.locator('.mobile-nav').isVisible(), true);
    assert.equal(await page.locator('.sidebar').isVisible(), false);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await screenshot({ path: path.join(output, 'mobile-v2-home.png'), fullPage: true });
  await screenshot({ path: path.join(output, 'mobile-v2-home-viewport.png') });
  check('Layouts fit 320–1440px; primary mobile controls have 44px touch targets');

  await page.locator('#global-search').fill('5 невест');
  assert.equal(await page.locator('.search-clear').isVisible(), true);
  await page.locator('#global-search').press('Enter');
  await page.locator('#catalog-results .anime-card').first().waitFor({ timeout: 45_000 });
  await fits();
  await screenshot({ path: path.join(output, 'mobile-v2-catalog.png'), fullPage: true });
  await page.locator('#global-search').fill('');
  await page.locator('#global-search').focus();
  await page.locator('.recent-search').waitFor();
  await screenshot({ path: path.join(output, 'mobile-v2-search.png') });
  await page.locator('#global-search').press('ArrowDown');
  assert.equal(await page.locator('.recent-search').evaluate(element => element === document.activeElement), true);
  await page.locator('.recent-search').click();
  assert.match(page.url(), /catalog\?q=/);
  assert.equal(await page.locator('#search-suggestions').isVisible(), false);
  await page.reload({ waitUntil: 'networkidle' });
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('yoru.searches.v1'))), ['5 невест']);
  check('Search works, recent queries persist, keyboard navigation and repeat search work');

  await page.goto(base, { waitUntil: 'networkidle' });
  await ready();
  await page.locator('.evening-card [data-action="random"]').click();
  await page.locator('#discovery-dialog[open]').waitFor();
  await fits();
  const first = await page.locator('.discovery-copy h3').innerText();
  await page.locator('[data-action="discovery-pick"]').click();
  assert.notEqual(await page.locator('.discovery-copy h3').innerText(), first);
  await page.locator('[data-mood="romance"]').click();
  assert.equal(await page.evaluate(() => discoveryItems().every(item => item.genres.includes('Романтика'))), true);
  const discoveryBounds = await page.locator('.discovery-poster img').boundingBox();
  assert.ok(discoveryBounds.height < 170);
  const discoveryActions = await page.locator('.discovery-actions').boundingBox();
  assert.ok(discoveryActions.y >= discoveryBounds.y + discoveryBounds.height + 8);
  assert.ok(await page.locator('#discovery-dialog [data-action="close-discovery"]').evaluate(element => element.getBoundingClientRect().top >= 0));
  await screenshot({ path: path.join(output, 'mobile-v2-discovery.png') });
  await page.locator('[data-action="discovery-detail"]').click();
  await page.locator('#detail-dialog .detail-copy h2').waitFor();
  assert.equal(await page.locator('#discovery-dialog').evaluate(element => element.open), false);
  await fits();
  await screenshot({ path: path.join(output, 'mobile-v2-detail.png') });
  check('Mood picker avoids immediate repeats, filters romance and opens the real release');

  await page.locator('[data-action="close-detail"]').click();
  await ready();
  await page.evaluate(() => {
    for (const item of state.home.popular.concat(state.home.latest)) state.library.history[item.alias] = { release: item, episode: 1, position: 10, updatedAt: Date.now() };
  });
  await page.locator('.evening-card [data-action="random"]').click();
  await page.locator('.discovery-empty').waitFor();
  await page.locator('#discovery-unseen').uncheck();
  await page.locator('.discovery-copy h3').waitFor();
  await page.locator('[data-action="close-discovery"]').click();
  await page.evaluate(() => { state.library.history = {}; });
  check('Unseen filter handles an exhausted collection and can be disabled');

  await page.locator('#profile-button').click();
  await page.locator('#account-dialog[open]').waitFor();
  await fits();
  const inputSize = await page.locator('#account-dialog input').first().evaluate(element => getComputedStyle(element).fontSize);
  assert.equal(inputSize, '16px');
  await screenshot({ path: path.join(output, 'mobile-v2-account.png') });
  await page.keyboard.press('Escape');
  check('Mobile account form fits the viewport and uses 16px inputs to avoid iOS zoom');

  await page.goto(`${base}/#/watch/sousou-no-frieren?episode=1`, { waitUntil: 'domcontentloaded' });
  await page.locator('#anime-video').waitFor();
  await page.evaluate(() => { state.player.video.muted = true; });
  await page.waitForFunction(() => state.player?.video.currentTime > 2 && !state.player.video.paused, null, { timeout: 60_000 });
  await fits();
  const playback = await page.evaluate(() => ({ width: state.player.video.videoWidth, audio: state.player.video.webkitAudioDecodedByteCount, time: state.player.video.currentTime }));
  assert.ok(playback.width > 0 && playback.audio > 0);
  await page.clock.install();
  await page.locator('#sleep-select').selectOption('15');
  await page.clock.fastForward(3500);
  await screenshot({ path: path.join(output, 'mobile-v2-player.png'), fullPage: true });
  await page.clock.fastForward(15 * 60_000 + 1500);
  await page.waitForFunction(() => state.player.video.paused);
  assert.equal(await page.locator('#sleep-select').inputValue(), 'off');
  assert.match(await page.locator('#sleep-status').innerText(), /Таймер завершён/);
  check('Mobile video decodes real audio and frames; 15-minute sleep timer pauses it', playback);

  await page.locator('#sleep-select').selectOption('episode');
  await page.evaluate(() => state.player.video.dispatchEvent(new Event('ended')));
  assert.match(await page.locator('#episode-subtitle').innerText(), /^Серия 1/);
  assert.equal(await page.locator('#sleep-select').inputValue(), 'off');
  await page.locator('#sleep-select').selectOption('30');
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await ready();
  assert.equal(await page.evaluate(() => sleep.timer), null);
  check('End-of-episode sleep prevents auto-next; leaving the player clears the timer');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('.anime-card').first().evaluate(element => getComputedStyle(element).animationName), 'none');
  check('Reduced-motion preference disables the new animations');
  assert.deepEqual(report.browserErrors, []);
  assert.deepEqual(report.consoleErrors, []);
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack;
  console.error(error);
  await page.screenshot({ path: path.join(output, 'mobile-v2-failure.png'), fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, 'mobile-browser-report.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
