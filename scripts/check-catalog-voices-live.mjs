import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';
import { buildPages } from '../lib/pages.mjs';
import { readDeployment } from '../lib/deployment.mjs';

const site = process.env.SITE_URL || 'https://yoru-anime.github.io';
const staged = process.env.YORU_TEST_STAGE_PAGES === '1';
const reportName = `catalog-voices-${staged ? 'staged' : 'live'}`;
const output = path.join(ROOT, 'verification');
await mkdir(output, { recursive: true });
const report = { site, staged, startedAt: new Date().toISOString(), checks: [], browserErrors: [] };
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`OK ${name}`); };
let directory;
if (staged) {
  directory = await mkdtemp(path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'yoru-catalog-live-'));
  await buildPages({ outputDirectory: directory, deployment: { ...await readDeployment(), siteOrigin: site } });
}
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
if (staged) await context.route(`${site}/**`, async route => {
  const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
  const file = path.resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!file.startsWith(`${directory}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) return route.fulfill({ status: 404 });
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
  return route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
});
const page = await context.newPage();
page.on('pageerror', error => report.browserErrors.push(error.message));
const alias = 'sousou-no-frieren';
const catalog = '/catalog?q=Sousou%20no%20Frieren';
const card = () => page.locator(`#catalog-results .anime-card[data-alias="${alias}"]`);
const ready = provider => page.waitForFunction(expected => {
  const player = state.player, video = player?.video;
  return player?.provider === expected && !player.loading && video.readyState >= 3 && video.videoWidth >= 854 && video.currentTime > 2 && video.webkitAudioDecodedByteCount > 0;
}, provider, { timeout: 90_000 });
const playback = () => page.evaluate(() => {
  const p = state.player, v = p.video;
  return { provider: p.provider, episode: p.episode.number, width: v.videoWidth, height: v.videoHeight, audio: v.webkitAudioDecodedByteCount, frames: v.getVideoPlaybackQuality().totalVideoFrames };
});
try {
  await page.goto(`${site}/#${catalog}`, { waitUntil: 'domcontentloaded' });
  await card().waitFor({ timeout: 45_000 });
  const settled = () => page.waitForFunction(alias => ['dreamcast', 'anidub'].every(provider => catalogVoiceState(alias, provider) !== 'pending'), alias, { timeout: 90_000 });
  await settled();
  if (await page.evaluate(alias => ['dreamcast', 'anidub'].some(provider => catalogVoiceState(alias, provider) === 'unreachable'), alias)) {
    await page.locator('[data-action=retry-catalog-voices]').click();
    await settled();
  }
  assert.deepEqual(await card().locator('.catalog-voice-select option:enabled').evaluateAll(options => options.map(option => option.value)), ['anilibria', 'dreamcast', 'anidub']);
  check('The public catalog confirms AniLibria, Dream Cast and AniDUB for the same canonical anime');

  for (const provider of ['dreamcast', 'anidub', 'anilibria']) {
    await page.locator('select[name=provider]').selectOption(provider);
    await page.waitForFunction(provider => state.catalogSession?.options.provider === provider, provider);
    assert.equal(await card().locator('.catalog-voice-select').inputValue(), provider);
    assert.equal(await card().locator('.catalog-watch').isEnabled(), true);
    assert.match(page.url(), /q=Sousou/);
    if (provider === 'dreamcast') {
      for (const width of [320, 390, 768, 1440]) {
        await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Catalog overflow at ${width}`);
        if ([390, 1440].includes(width)) await page.screenshot({ path: path.join(output, `${reportName}-${width}.png`), fullPage: true, animations: 'disabled' });
      }
      check('The catalog studio filter and card controls fit 320–1440px');
    }
    await card().locator('.catalog-watch').click();
    await ready(provider);
    assert.match(page.url(), new RegExp(`voice=${provider}`));
    check(`${provider}: the catalog launches real video and audio in the selected studio`, await playback());
    await page.evaluate(() => state.player.video.pause());
    if (provider === 'dreamcast') {
      await page.locator('#voice-select option[value=anidub]:enabled').waitFor({ state: 'attached', timeout: 60_000 });
      await page.locator('#voice-select').selectOption('anidub');
      await ready('anidub');
      await page.waitForFunction(() => parseRoute().params.get('voice') === 'anidub');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await ready('anidub');
      check('Changing studio after a catalog launch survives a full public-page reload', await playback());
    }
    await page.evaluate(route => navigate(route), catalog);
    await card().waitFor({ timeout: 45_000 });
    await settled();
  }
  await card().locator('.card-name').click();
  await page.locator('#detail-voice-select option[value=dreamcast]:enabled').waitFor({ state: 'attached', timeout: 60_000 });
  await page.locator('#detail-voice-select').selectOption('dreamcast');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('#detail-dialog').evaluate(dialog => dialog.scrollWidth > dialog.clientWidth + 1), false);
  await page.screenshot({ path: path.join(output, `${reportName}-details-mobile.png`), animations: 'disabled' });
  await page.locator('#detail-dialog .detail-actions [data-action=watch]').click();
  await ready('dreamcast');
  check('Choosing Dream Cast in the mobile anime details opens that studio in the player', await playback());
  await page.evaluate(() => navigate('/'));
  await page.waitForFunction(() => state.view === 'home' && !state.player);
  assert.deepEqual(report.browserErrors, []);
  report.success = true;
} catch (error) {
  report.success = false; report.error = error.stack; console.error(error); process.exitCode = 1;
  report.status = await page.evaluate(() => ({ catalog: document.querySelector('#catalog-voice-status')?.textContent, player: document.querySelector('#player-status')?.textContent })).catch(() => null);
  await page.screenshot({ path: path.join(output, `${reportName}-failure.png`), fullPage: true, animations: 'disabled' }).catch(() => {});
} finally {
  await browser.close(); report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, `${reportName}-report.json`), JSON.stringify(report, null, 2));
}
