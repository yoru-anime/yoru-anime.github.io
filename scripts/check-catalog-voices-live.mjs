import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isIP } from 'node:net';
import { ROOT } from '../lib/source.mjs';
import { buildPages } from '../lib/pages.mjs';
import { readDeployment } from '../lib/deployment.mjs';

const site = process.env.SITE_URL || 'https://yoru-anime.github.io';
const staged = process.env.YORU_TEST_STAGE_PAGES === '1';
const deployment = await readDeployment();
const backendIP = process.env.YORU_TEST_BACKEND_IP || '';
if (backendIP && isIP(backendIP) !== 4) throw new Error('YORU_TEST_BACKEND_IP must be an IPv4 address.');
const reportName = `catalog-voices-${staged ? 'staged' : 'live'}`;
const output = path.join(ROOT, 'verification');
await mkdir(output, { recursive: true });
const report = { site, staged, backendIP: backendIP || null, startedAt: new Date().toISOString(), checks: [], browserErrors: [], dataResponses: [], networkErrors: [] };
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`OK ${name}`); };
let directory;
if (staged) {
  directory = await mkdtemp(path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'yoru-catalog-live-'));
  await buildPages({ outputDirectory: directory, deployment: { ...deployment, siteOrigin: site } });
}
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required', ...(backendIP ? [`--host-resolver-rules=MAP ${new URL(deployment.backendOrigin).hostname} ${backendIP}`] : [])] });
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
const reportPath = url => url.pathname.startsWith('/media/') ? '/media/[signed]' : url.pathname;
const requestStarted = new WeakMap();
page.on('request', request => requestStarted.set(request, Date.now()));
page.on('response', response => {
  const url = new URL(response.url());
  if (url.pathname.startsWith('/data/')) report.dataResponses.push({ path: url.pathname, provider: url.searchParams.get('provider'), status: response.status(), elapsedMs: Date.now() - requestStarted.get(response.request()) });
  if (response.status() >= 400) report.networkErrors.push({ path: reportPath(url), status: response.status() });
});
page.on('requestfailed', request => report.networkErrors.push({ path: reportPath(new URL(request.url())), error: request.failure()?.errorText }));
let activeAlias;
const catalog = '/catalog?q=Sousou%20no%20Frieren';
const card = () => page.locator(`#catalog-results .anime-card[data-alias="${activeAlias}"]`);
async function catalogCard(provider = '') {
  await page.evaluate(route => navigate(route), `${catalog}${provider ? `&provider=${provider}` : ''}`);
  await page.waitForFunction(provider => state.view === 'catalog' && state.catalogSession?.options.provider === provider, provider, { timeout: 45_000 });
  const result = await page.evaluate(provider => {
    const session = state.catalogSession;
    const item = session.items.find(item => item.year === 2023 && (!provider || item.provider === provider));
    return { alias: item?.alias, independent: session.independent, sources: item?.catalogSources || [], notice: document.querySelector('#catalog-results .source-notice[role=status]')?.textContent };
  }, provider);
  assert.equal(result.independent, true);
  assert.ok(result.alias, `No independent ${provider || 'combined'} Frieren release. ${result.notice || ''}`);
  activeAlias = result.alias;
  await card().waitFor();
  return result;
}
const ready = provider => page.waitForFunction(expected => {
  if (typeof state === 'undefined') return false;
  const player = state.player, video = player?.video;
  return player?.provider === expected && !player.loading && video.readyState >= 3 && video.videoWidth >= 854 && video.currentTime > 2 && video.webkitAudioDecodedByteCount > 0;
}, provider, { timeout: 90_000 });
const playback = () => page.evaluate(() => {
  const p = state.player, v = p.video;
  return { provider: p.provider, episode: p.episode.number, width: v.videoWidth, height: v.videoHeight, audio: v.webkitAudioDecodedByteCount, frames: v.getVideoPlaybackQuality().totalVideoFrames, position: v.currentTime, paused: v.paused };
});
async function confirmAgeIfRequired(provider) {
  await page.waitForFunction(expected => document.querySelector('#age-form') || state.player?.provider === expected && state.player.hls, provider, { timeout: 45_000 });
  if (!await page.locator('#age-form').count()) return;
  assert.equal(await page.locator('video').count(), 0);
  await page.locator('[name=birthDate]').fill('1990-01-01');
  await page.locator('[name=confirmed]').check();
  await page.locator('#age-form button').click();
  await page.waitForFunction(expected => !document.querySelector('#age-form') && state.player?.provider === expected && state.player.hls, provider, { timeout: 45_000 });
  check('The public age gate confirms adulthood before initializing restricted video');
}
try {
  await page.goto(`${site}/#${catalog}`, { waitUntil: 'domcontentloaded' });
  await page.locator('#catalog-filters').waitFor({ timeout: 30_000 });
  const combined = await catalogCard();
  const expected = combined.sources.map(source => source.provider);
  assert.ok(expected.includes('dreamcast') && expected.includes('anidub'));
  assert.deepEqual(await card().locator('.catalog-voice-select option:enabled').evaluateAll(options => options.map(option => option.value)), expected);
  check('The public catalog merges matching studio releases and retains their independent identities', combined);

  for (const provider of ['dreamcast', 'anidub', 'anilibria']) {
    await page.locator('select[name=provider]').selectOption(provider);
    await page.waitForFunction(provider => state.catalogSession?.options.provider === provider, provider, { timeout: 45_000 });
    activeAlias = await page.evaluate(provider => state.catalogSession.items.find(item => item.year === 2023 && item.provider === provider)?.alias, provider);
    assert.ok(activeAlias, `No independent ${provider} catalog release`);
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
    await confirmAgeIfRequired(provider);
    await ready(provider);
    assert.match(page.url(), new RegExp(`voice=${provider}`));
    check(`${provider}: the catalog launches real video and audio in the selected studio`, await playback());
    await page.evaluate(() => state.player.video.pause());
    if (provider === 'dreamcast') {
      await page.locator('#voice-select option[value=anidub]:enabled').waitFor({ state: 'attached', timeout: 60_000 });
      await page.locator('#voice-select').selectOption('anidub');
      await confirmAgeIfRequired('anidub');
      await ready('anidub');
      await page.waitForFunction(() => parseRoute().params.get('voice') === 'anidub');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await ready('anidub');
      check('Changing studio after a catalog launch survives a full public-page reload', await playback());
    }
    await catalogCard();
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
  report.status = await page.evaluate(() => {
    const player = state.player, video = player?.video;
    return {
      route: location.hash,
      catalog: document.querySelector('#catalog-voice-status')?.textContent,
      player: document.querySelector('#player-status')?.textContent,
      statusVisible: !document.querySelector('#player-status')?.hidden,
      toast: document.querySelector('#toast')?.textContent,
      provider: player?.provider, loading: player?.loading, awaitingVoice: player?.awaitingVoice,
      selection: player?.selection, playback: player?.playback,
      video: video ? { readyState: video.readyState, networkState: video.networkState, time: video.currentTime, paused: video.paused, seeking: video.seeking, width: video.videoWidth, height: video.videoHeight, audio: video.webkitAudioDecodedByteCount, error: video.error?.message } : null,
    };
  }).catch(() => null);
  await page.screenshot({ path: path.join(output, `${reportName}-failure.png`), fullPage: true, animations: 'disabled' }).catch(() => {});
} finally {
  await browser.close(); report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, `${reportName}-report.json`), JSON.stringify(report, null, 2));
}
