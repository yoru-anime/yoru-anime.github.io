import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import { rootCertificates } from 'node:tls';
import { readFile } from 'node:fs/promises';
import { ROOT } from '../lib/source.mjs';

const base = process.env.SITE_URL || 'https://127.0.0.1:4174';
const output = path.join(ROOT, 'verification');
await mkdir(output, { recursive: true });
const report = { startedAt: new Date().toISOString(), checks: [], browserErrors: [], consoleErrors: [], failedRequests: [] };
const browser = await chromium.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  args: ['--autoplay-policy=no-user-gesture-required'],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
const page = await context.newPage();
page.on('pageerror', error => report.browserErrors.push(error.message));
page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
page.on('requestfailed', request => { if (request.failure()?.errorText !== 'net::ERR_ABORTED') report.failedRequests.push({ url: request.url(), error: request.failure()?.errorText }); });
const check = (name, detail) => { report.checks.push({ name, passed: true, ...(detail || {}) }); console.log(`OK ${name}`); };

try {
  const health = await new Promise((resolve, reject) => {
    readFile(path.join(ROOT, 'private', 'localhost-cert.pem')).then(ca => {
      https.get(`${base}/health`, { ca: [...rootCertificates, ca] }, response => { let body = ''; response.on('data', chunk => { body += chunk; }); response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } }); }).on('error', reject);
    }, reject);
  });
  assert.equal(health.externalApi, false);
  check('No external provider API');
  await page.goto(base, { waitUntil: 'networkidle' });
  if ((await page.title()).includes('pinggy.io')) await page.getByRole('button', { name: 'Enter site', exact: true }).click();
  await page.locator('#hero-title').waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(async () => {
    const images = [...document.querySelectorAll('.home-grid img')];
    images.forEach(image => { image.loading = 'eager'; });
    await Promise.all(images.map(image => image.decode().catch(() => {})));
  });
  assert.match(await page.title(), /YORU/);
  assert.ok(await page.locator('.anime-card').count() >= 10);
  await page.screenshot({ path: path.join(output, 'desktop-home.png'), fullPage: true });
  check('Desktop home and real catalog');

  await page.locator('#global-search').fill('Фрирен');
  await page.locator('#global-search').press('Enter');
  await page.locator('#catalog-results .anime-card').first().waitFor({ timeout: 45_000 });
  assert.ok(await page.locator('#catalog-results .anime-card').count() >= 1);
  assert.match(await page.locator('#catalog-results').innerText(), /Фрирен/);
  check('Russian catalog search');
  await page.goto(`${base}/#/catalog?genre=29&year=2023`, { waitUntil: 'domcontentloaded' });
  await page.locator('#catalog-results .anime-card').first().waitFor({ timeout: 45_000 });
  assert.equal(await page.locator('select[name="genre"]').inputValue(), '29');
  assert.equal(await page.locator('select[name="year"]').inputValue(), '2023');
  assert.ok((await page.locator('.card-info').allTextContents()).every(value => value.includes('2023')));
  check('Catalog genre and year filters');

  await page.goto(`${base}/#/anime/sousou-no-frieren`, { waitUntil: 'domcontentloaded' });
  await page.locator('#detail-dialog .detail-copy h2').waitFor();
  assert.equal(await page.locator('#detail-dialog .episode-number').count(), 28);
  await page.locator('#detail-dialog [data-action="favorite"]').click();
  assert.equal(await page.locator('#favorite-count').textContent(), '1');
  await page.reload();
  await page.locator('#detail-dialog .detail-copy h2').waitFor();
  assert.equal(await page.locator('#detail-dialog [data-action="favorite"]').getAttribute('aria-pressed'), 'true');
  await page.screenshot({ path: path.join(output, 'desktop-details.png'), fullPage: true });
  check('28 real episodes and persistent favorites');

  await page.locator('#detail-dialog [data-action="watch"]').first().click();
  await page.locator('#anime-video').waitFor();
  await page.evaluate(() => { document.querySelector('video').muted = true; });
  await page.waitForFunction(() => { const video = document.querySelector('video'); return video && video.readyState >= 3 && video.currentTime > 3; }, null, { timeout: 60_000 });
  const playback = await page.evaluate(() => {
    const video = document.querySelector('video');
    return { time: video.currentTime, duration: video.duration, width: video.videoWidth, height: video.videoHeight, decodedAudioBytes: video.webkitAudioDecodedByteCount || 0, frames: video.getVideoPlaybackQuality().totalVideoFrames };
  });
  assert.ok(playback.width > 0 && playback.frames > 0);
  assert.ok(playback.decodedAudioBytes > 0);
  assert.ok(playback.duration > 1200);
  check('Real HLS playback with decoded video and audio', playback);
  await page.screenshot({ path: path.join(output, 'desktop-player.png'), fullPage: true });

  await page.evaluate(() => { const video = document.querySelector('video'); video.currentTime = 48; });
  await page.waitForFunction(() => document.querySelector('video').currentTime >= 49);
  await page.locator('#quality-select').selectOption('480');
  await page.waitForFunction(() => { const video = document.querySelector('video'); return video.videoWidth > 0 && video.videoHeight === 480 && video.currentTime >= 48 && !video.paused && video.readyState >= 3; }, null, { timeout: 60_000 });
  check('Quality switches to 480p and preserves position');
  await page.evaluate(() => document.querySelector('video').pause());
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('yoru.library.v1')).history['sousou-no-frieren']);
  assert.ok(saved.position >= 48);
  await page.reload();
  await page.waitForFunction(() => { const video = document.querySelector('video'); return video?.currentTime >= 45 && video.readyState >= 3; }, null, { timeout: 60_000 });
  check('Progress restores after page reload', { savedPosition: saved.position });

  await page.locator('[data-action="next-episode"]').click();
  await page.waitForFunction(() => document.querySelector('#episode-subtitle')?.textContent.startsWith('Серия 2'));
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 3 && document.querySelector('video').currentTime > 2, null, { timeout: 60_000 });
  assert.equal(await page.locator('.playlist-episode.active').getAttribute('data-episode'), '2');
  check('Episode switching plays the actual second episode');

  await page.goto(`${base}/#/history`, { waitUntil: 'domcontentloaded' });
  await page.locator('.history-item').waitFor();
  check('History lists watched anime');
  await page.locator('[data-action="clear-history"]').click();
  await page.locator('[data-action="undo-history"]').click();
  await page.locator('.history-item').waitFor();
  check('Clearing history can be undone');

  await page.goto(`${base}/#/favorites`, { waitUntil: 'domcontentloaded' });
  await page.locator('.anime-card').waitFor();
  assert.equal(await page.locator('.anime-card').count(), 1);
  check('Favorites collection');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.locator('#hero-title').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.ok(await page.locator('.mobile-nav').isVisible());
  await page.screenshot({ path: path.join(output, 'mobile-home.png'), fullPage: true });
  await page.locator('.mobile-nav [data-nav="favorites"]').click();
  await page.waitForFunction(() => state.view === 'favorites');
  await page.locator('.anime-card').waitFor();
  await page.locator('.poster-button').first().click();
  await page.locator('#detail-dialog .detail-copy h2').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: path.join(output, 'mobile-details.png'), fullPage: true });
  check('390px mobile layout and navigation');
  assert.deepEqual(report.browserErrors, []);
  assert.deepEqual(report.consoleErrors, []);
  check('No browser JavaScript or console errors');
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack;
  console.error(error);
  await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, 'browser-report.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
