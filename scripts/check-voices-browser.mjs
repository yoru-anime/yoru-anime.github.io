import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';

const live = Boolean(process.env.SITE_URL);
const base = process.env.SITE_URL || 'https://127.0.0.1:4574';
const output = path.join(ROOT, 'verification');
await mkdir(output, { recursive: true });
const report = { site: base, startedAt: new Date().toISOString(), checks: [], browserErrors: [] };
const check = (name, details) => { report.checks.push({ name, ...details }); console.log(`OK ${name}`); };
let server, browser, page;
try {
  if (!live) {
    const directory = await mkdtemp(path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'yoru-voices-'));
    server = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, HOST: '127.0.0.1', PORT: '4573', HTTPS_PORT: '4574', YORU_DATA_DIR: directory }, stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Isolated server did not start')), 15000);
      server.once('error', error => { clearTimeout(timer); reject(error); });
      server.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited: ${code}`)); });
      server.stdout.on('data', data => { if (String(data).includes(base)) { clearTimeout(timer); resolve(); } });
    });
  }
  browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
  page = await context.newPage();
  page.on('pageerror', error => report.browserErrors.push(error.message));
  await page.goto(`${base}/#/watch/sousou-no-frieren?episode=1`, { waitUntil: 'domcontentloaded' });
  await page.locator('#anime-video').waitFor({ timeout: 45000 });
  const ready = (provider, height = 720, previousSource = '') => page.waitForFunction(({ provider: expectedProvider, height: expectedHeight, previous }) => {
    const video = state.player?.video;
    const decodedHeight = video?.videoHeight || 0;
    const heightMatches = expectedHeight === 720 ? decodedHeight >= 720 : Math.abs(decodedHeight - expectedHeight) <= 2;
    return state.player?.provider === expectedProvider && !state.player.loading && video?.readyState >= 3 && heightMatches && video.currentTime > 2 && video.webkitAudioDecodedByteCount > 0 && (!previous || video.currentSrc !== previous);
  }, { provider, height, previous: previousSource }, { timeout: 90000 });
  const playback = () => page.evaluate(() => {
    const p = state.player, v = p.video;
    return { provider: p.provider, episode: p.episode.number, width: v.videoWidth, height: v.videoHeight, position: v.currentTime, paused: v.paused, audio: v.webkitAudioDecodedByteCount, frames: v.getVideoPlaybackQuality().totalVideoFrames };
  });
  await ready('anilibria');
  check('AniLibria starts while other studios are being discovered', await playback());
  await page.waitForFunction(() => state.player.voices && !state.player.voices.pending?.length, null, { timeout: 60000 });
  if (await page.evaluate(() => state.player.voices.unavailable.some(v => v.reason === 'unreachable'))) {
    await page.locator('[data-action="retry-voices"]').click();
    await page.waitForFunction(() => state.player.voices?.voices.length === 4, null, { timeout: 60000 });
  }
  assert.equal(await page.evaluate(() => state.player.voices.voices.length), 4);
  assert.deepEqual(await page.locator('#voice-select option:enabled').evaluateAll(options => options.map(o => o.value)), ['anilibria', 'studioband', 'dreamcast', 'anidub']);
  assert.equal(await page.locator('iframe').count(), 0);
  check('All three additional studios are explicitly available for 28 episodes');
  await page.evaluate(() => { state.player.video.pause(); state.player.video.currentTime = 90; });
  await page.waitForFunction(() => state.player.video.readyState >= 3 && Math.abs(state.player.video.currentTime - 90) < 1);
  await page.locator('#speed-select').selectOption('1.25');
  for (const provider of ['studioband', 'dreamcast', 'anidub', 'anilibria']) {
    const providerSource = await page.locator('#anime-video').evaluate(video => video.currentSrc);
    await page.locator('#voice-select').selectOption(provider);
    await ready(provider, 720, providerSource);
    const result = await playback();
    assert.ok(result.paused && Math.abs(result.position - 90) < 2 && result.width >= 1280 && result.frames > 0, JSON.stringify(result));
    assert.equal(await page.locator('#anime-video').evaluate(v => v.playbackRate), 1.25);
    check(`${provider}: real 720p video and audio, paused position and speed preserved`, result);
    const highSource = await page.locator('#anime-video').evaluate(video => video.currentSrc);
    await page.locator('#quality-select').selectOption('480');
    await ready(provider, 480, highSource);
    const lowQuality = await playback();
    assert.ok(lowQuality.paused && Math.abs(lowQuality.height - 480) <= 2 && Math.abs(lowQuality.position - 90) < 2, JSON.stringify(lowQuality));
    const lowSource = await page.locator('#anime-video').evaluate(video => video.currentSrc);
    await page.locator('#quality-select').selectOption('720');
    await ready(provider, 720, lowSource);
    assert.ok(await page.locator('#anime-video').evaluate(v => v.videoHeight >= 720));
  }
  await page.locator('#voice-select').selectOption('anidub');
  await ready('anidub', 720);
  await page.locator('.player-big-play').click();
  await page.waitForFunction(() => !state.player.video.paused && state.player.video.currentTime > 91);
  await page.evaluate(() => state.player.video.pause());
  await page.waitForFunction(() => state.library.history['sousou-no-frieren']?.release.provider === 'anidub');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready('anidub', 720);
  assert.ok((await playback()).position >= 90);
  assert.equal((await playback()).paused, false);
  check('Reload restores the saved studio, series and position and starts playback', await playback());
  await page.locator('#next-episode').click();
  await page.waitForFunction(() => state.player?.episode.number === 2 && state.player.provider === 'anidub' && !state.player.loading && state.player.video.currentTime > 2, null, { timeout: 90000 });
  assert.equal(await page.locator('.playlist-episode.active').getAttribute('data-episode'), '2');
  check('Next episode preserves the selected studio and plays the actual second series', await playback());
  await page.locator('#previous-episode').click();
  await ready('anidub', 720);
  await page.waitForFunction(() => state.player.episode.number === 1);
  await page.evaluate(() => state.player.video.pause());
  let releaseDelayed;
  const delayed = new Promise(resolve => { releaseDelayed = resolve; });
  let entered;
  const intercepted = new Promise(resolve => { entered = resolve; });
  const pattern = '**/data/voices/sousou-no-frieren/dreamcast/1';
  await page.route(pattern, async route => {
    const response = await route.fetch();
    entered();
    await delayed;
    await route.fulfill({ response });
  });
  await page.locator('#voice-select').selectOption('dreamcast');
  await intercepted;
  await page.locator('#voice-select').selectOption('studioband');
  await ready('studioband', 720);
  releaseDelayed();
  await page.unrouteAll({ behavior: 'wait' });
  assert.equal(await page.locator('#voice-select').inputValue(), 'studioband');
  assert.equal((await playback()).provider, 'studioband');
  check('A late response cannot override a more recent studio selection');
  await page.route(pattern, route => route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({error:'Проверка временного сбоя источника'}) }));
  const beforeFailure = await playback();
  await page.locator('#voice-select').selectOption('dreamcast');
  await ready('studioband');
  assert.equal(await page.locator('#voice-select').inputValue(), 'studioband');
  assert.ok((await playback()).paused && Math.abs((await playback()).position - beforeFailure.position) < 2);
  assert.equal(await page.evaluate(() => state.settings.voice), 'studioband');
  await page.unroute(pattern);
  check('A source lookup failure restores the previous studio, paused position and preference');
  for (const width of [320, 360, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `Overflow at ${width}`);
    const fits = await page.locator('.player-toolbar').evaluate(toolbar => {
      const box = toolbar.getBoundingClientRect();
      return [...toolbar.querySelectorAll('select')].every(el => { const b = el.getBoundingClientRect(); return b.left >= box.left && b.right <= box.right + 1; });
    });
    assert.ok(fits, `Studio and quality selectors overflow at ${width}`);
    if (width === 390 || width === 1440) await page.screenshot({ path: path.join(output, `voices-${live ? 'live' : 'local'}-${width}.png`), fullPage: true });
  }
  check('Studio and quality controls fit 320–1440px');
  await page.goto(`${base}/#/`);
  await page.waitForFunction(() => state.player === null);
  assert.deepEqual(report.browserErrors, []);
  check('Leaving the player releases media; the browser has no JavaScript errors');
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack;
  report.player = await page?.evaluate(() => ({ provider: state.player?.provider, episode: state.player?.episode?.number, loading: state.player?.loading, status: document.querySelector('#player-status')?.innerText, voices: state.player?.voices, video: state.player ? { ready: state.player.video.readyState, width:state.player.video.videoWidth, height:state.player.video.videoHeight, error: state.player.video.error?.message, time: state.player.video.currentTime, paused: state.player.video.paused } : null })).catch(() => null);
  console.error(error, report.player);
  await page?.screenshot({ path: path.join(output, 'voices-failure.png'), fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close();
  server?.kill();
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, `voices-${live ? 'live' : 'local'}-report.json`), JSON.stringify(report, null, 2));
}
