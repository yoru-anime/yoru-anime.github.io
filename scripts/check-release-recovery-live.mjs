import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isIP } from 'node:net';
import { buildPages } from '../lib/pages.mjs';
import { ROOT } from '../lib/source.mjs';
import { readDeployment } from '../lib/deployment.mjs';

const deployment = await readDeployment();
const site = process.env.SITE_URL || deployment.siteOrigin;
const staged = process.env.YORU_TEST_STAGE_PAGES === '1';
const simulatedReleaseOutage = process.env.YORU_TEST_ANILIBRIA_OUTAGE === '1';
const backendIP = process.env.YORU_TEST_BACKEND_IP || '';
if (backendIP && isIP(backendIP) !== 4) throw new Error('YORU_TEST_BACKEND_IP must be an IPv4 address.');
const output = path.join(ROOT, 'verification');
const name = `release-recovery-${simulatedReleaseOutage ? 'outage-' : ''}${staged ? 'staged' : 'live'}`;
await mkdir(output, { recursive: true });
const report = { site, backend: deployment.backendOrigin, backendIP: backendIP || null, staged, simulatedReleaseOutage, startedAt: new Date().toISOString(), checks: [], browserErrors: [], dataResponses: [], networkErrors: [] };
const check = (message, details = {}) => { report.checks.push({ message, ...details }); console.log(`OK ${message}`); };
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', ...(backendIP ? [`--host-resolver-rules=MAP ${new URL(deployment.backendOrigin).hostname} ${backendIP}`] : [])] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
if (staged) {
  const directory = await mkdtemp(path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'yoru-recovery-live-'));
  await buildPages({ outputDirectory: directory, deployment: { ...deployment, siteOrigin: site } });
  await context.route(`${site}/**`, async route => {
    const pathname = decodeURIComponent(new URL(route.request().url()).pathname);
    const file = path.resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (!file.startsWith(`${directory}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) return route.fulfill({ status: 404 });
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
    return route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
  });
}
const page = await context.newPage();
page.setDefaultTimeout(25_000);
page.on('pageerror', error => report.browserErrors.push(error.message));
page.on('response', response => {
  const url = new URL(response.url());
  if (url.pathname.startsWith('/data/')) report.dataResponses.push({ path: url.pathname, provider: url.searchParams.get('provider'), status: response.status() });
});
page.on('requestfailed', request => report.networkErrors.push({ path: new URL(request.url()).pathname.startsWith('/media/') ? '/media/[signed]' : new URL(request.url()).pathname, error: request.failure()?.errorText }));
const alias = 'sousou-no-frieren';
if (simulatedReleaseOutage) {
  await context.route(`${deployment.backendOrigin}/data/release/${alias}*`, route => route.fulfill({
    status: 502, json: { error: 'Проверка временной недоступности AniLibria.' },
  }));
}
const ready = (provider, episode) => page.waitForFunction(({ provider, episode }) => {
  if (typeof state === 'undefined') return false;
  const player = state.player, video = player?.video;
  return player?.provider === provider && player.episode?.number === episode && !player.loading && video.readyState >= 3 && video.videoWidth >= 854 && video.currentTime > 2 && video.webkitAudioDecodedByteCount > 0;
}, { provider, episode }, { timeout: 90_000 });
const playback = () => page.evaluate(() => {
  const player = state.player, video = player.video;
  return { alias: player.release.alias, provider: player.provider, episode: player.episode.number, width: video.videoWidth, height: video.videoHeight, audio: video.webkitAudioDecodedByteCount, frames: video.getVideoPlaybackQuality().totalVideoFrames, time: video.currentTime };
});
async function confirmAgeIfRequired(provider) {
  await page.waitForFunction(expected => document.querySelector('#age-form') || state.player?.provider === expected && state.player.hls, provider, { timeout: 45_000 });
  if (!await page.locator('#age-form').count()) return;
  assert.equal(await page.locator('video').count(), 0);
  await page.locator('[name=birthDate]').fill('1990-01-01');
  await page.locator('[name=confirmed]').check();
  await page.locator('#age-form button').click();
  await page.waitForFunction(expected => !document.querySelector('#age-form') && state.player?.provider === expected && state.player.hls, provider, { timeout: 45_000 });
  check('Recovered restricted playback asks for adulthood confirmation before initializing media');
}
async function openStudioDetail(provider) {
  await page.waitForFunction(() => document.querySelector('#detail-dialog .release-recovery, #detail-voice-select'), null, { timeout: 50_000 });
  if (await page.locator('#detail-dialog .release-recovery').count()) {
    const link = page.locator('#detail-dialog .release-alternative').filter({ hasText: provider === 'dreamcast' ? 'Dream Cast' : 'AniDUB' });
    await link.waitFor({ timeout: 30_000 });
    await link.click();
  } else {
    check('AniLibria answered successfully on this visit; its independent studio picker remains available');
  }
  await page.locator(`#detail-voice-select option[value=${provider}]:enabled`).waitFor({ state: 'attached', timeout: 40_000 });
  await page.locator('#detail-voice-select').selectOption(provider);
}
try {
  await page.goto(`${site}/#/anime/${alias}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#detail-dialog .release-recovery, #detail-voice-select'), null, { timeout: 50_000 });
  report.recoveredDetails = Boolean(await page.locator('#detail-dialog .release-recovery').count());
  if (simulatedReleaseOutage) assert.equal(report.recoveredDetails, true, 'The failed release must open independent studio recovery.');
  if (report.recoveredDetails) {
    await page.locator('#detail-dialog .release-alternative').filter({ hasText: 'Dream Cast' }).waitFor({ timeout: 30_000 });
    assert.match(await page.locator('#detail-dialog .detail-copy h2').innerText(), /Фрирен/);
    assert.equal(await page.evaluate(alias => state.releases.has(alias), alias), false);
    assert.ok(report.dataResponses.some(response => response.path === `/data/release/${alias}` && response.status === 502));
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
      assert.equal(await page.evaluate(() => { const dialog = document.querySelector('#detail-dialog'); return dialog.scrollWidth > dialog.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1 || [...dialog.querySelectorAll('.release-alternative')].some(button => button.scrollWidth > button.clientWidth + 1); }), false, `Recovery overflow at ${width}`);
      if ([390, 1440].includes(width)) await page.screenshot({ path: path.join(output, `${name}-${width}.png`), animations: 'disabled' });
    }
    check(`${simulatedReleaseOutage ? 'A simulated' : 'The real'} AniLibria failure retains Frieren details and independently finds the same season at other studios`, { alternatives: await page.locator('#detail-dialog .release-alternative').allTextContents() });
  }
  await openStudioDetail('dreamcast');
  await page.locator('#detail-dialog .episode-number[data-episode="2"]').click();
  await ready('dreamcast', 2);
  assert.match(page.url(), /watch\/dreamcast-\d+\?episode=2&voice=dreamcast/);
  check('Dream Cast verifies its own release and plays real video and audio after recovery', await playback());
  await page.evaluate(() => state.player.video.pause());
  const beforeReload = report.dataResponses.length;
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready('dreamcast', 2);
  assert.equal(report.dataResponses.slice(beforeReload).some(response => response.path === `/data/release/${alias}`), false, 'Reloading the selected studio must not fetch the original release.');
  check('Reload preserves the independent Dream Cast release, studio and episode', await playback());
  await page.evaluate(() => navigate('/watch/sousou-no-frieren?episode=2&voice=anilibria'));
  await page.waitForFunction(alias => document.querySelector('#main .release-recovery') || state.player?.release.alias === alias && document.querySelector('#voice-select'), alias, { timeout: 50_000 });
  report.recoveredPlayback = Boolean(await page.locator('#main .release-recovery').count());
  if (simulatedReleaseOutage) assert.equal(report.recoveredPlayback, true, 'Playback must offer another studio when the original release fails.');
  if (report.recoveredPlayback) {
    const alternative = page.locator('#main .release-alternative').filter({ hasText: 'AniDUB' });
    await alternative.waitFor({ timeout: 30_000 });
    assert.match(await alternative.getAttribute('href'), /episode=2&voice=anidub/);
    await alternative.click();
  } else {
    await ready('anilibria', 2);
    check('AniLibria recovered during the check and plays real video and audio', await playback());
    await page.locator('#voice-select option[value=anidub]:enabled').waitFor({ state: 'attached', timeout: 40_000 });
    await page.locator('#voice-select').selectOption('anidub');
  }
  await confirmAgeIfRequired('anidub');
  await ready('anidub', 2);
  check('Independent studio selection preserves episode two and plays real AniDUB video and audio', await playback());
  await page.screenshot({ path: path.join(output, `${name}-playback.png`), animations: 'disabled' });
  await page.evaluate(() => navigate('/'));
  await page.waitForFunction(() => state.view === 'home' && !state.player);
  assert.deepEqual(report.browserErrors, []);
  report.success = true;
} catch (error) {
  report.success = false; report.error = error.stack; console.error(error); process.exitCode = 1;
  report.status = await page.evaluate(() => ({ route: location.hash, text: document.querySelector('#detail-dialog[open]')?.innerText || document.querySelector('#main')?.innerText, provider: state.player?.provider, loading: state.player?.loading, video: state.player ? { state: state.player.video.readyState, error: state.player.video.error?.message, time: state.player.video.currentTime } : null })).catch(() => null);
  await page.screenshot({ path: path.join(output, `${name}-failure.png`), fullPage: true, animations: 'disabled' }).catch(() => {});
} finally {
  await browser.close(); report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, `${name}-report.json`), JSON.stringify(report, null, 2));
}
