import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ROOT } from '../lib/source.mjs';
import { tunnelState } from '../lib/public-access.mjs';

const tunnel = await tunnelState();
if (!tunnel) throw new Error('No active public tunnel');
const base = tunnel.url;
const report = { url: base, provider: tunnel.provider, startedAt: new Date().toISOString(), checks: [], assets: [], home: [], browserErrors: [], measurementScope: 'Two cold browser contexts and two sequential asset rounds from the tunnel host, without emulated network throttling. Provider warning is skipped for timing. Not a guarantee for other viewers.' };
const check = name => { report.checks.push(name); console.log(`OK ${name}`); };
const headers = { 'tunnl-skip-browser-warning': '1', 'X-FxTunnel-Skip-Warning': '1' };
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const expectedHero = await readFile(path.join(ROOT, 'public/assets/frieren-hero.webp'));
  for (let round = 1; round <= 2; round++) {
    const start = performance.now();
    const response = await fetch(base + '/assets/frieren-hero.webp', { headers: { ...headers, 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(15000) });
    const body = Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, 200);
    assert.ok(body.equals(expectedHero));
    const ms = Math.round(performance.now() - start);
    report.assets.push({ round, path: '/assets/frieren-hero.webp', bytes: body.length, ms, mbps: Number((body.length * 8 / ms / 1000).toFixed(3)) });
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, extraHTTPHeaders: headers });
    try {
      const page = await context.newPage();
      page.on('pageerror', error => report.browserErrors.push(error.message));
      const started = Date.now();
      await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.locator('#hero-title').waitFor();
      const firstScreenMs = Date.now() - started;
      await page.waitForFunction(() => typeof state !== 'undefined' && state.view === 'home', null, { timeout: 45000 });
      report.home.push({ round, firstScreenMs, interactiveMs: Date.now() - started, viewport: '390x844' });
    } finally { await context.close(); }
  }
  check('Identical YORU asset and mobile home load through the public tunnel');
  if (process.env.SKIP_VIDEO !== '1') {
    const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, extraHTTPHeaders: headers });
    try {
      const page = await context.newPage();
      page.on('pageerror', error => report.browserErrors.push(error.message));
      const started = Date.now();
      await page.goto(base + '/#/watch/sousou-no-frieren?episode=1', { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForFunction(() => typeof state !== 'undefined' && state.player?.episode?.number === 1 && state.player.video.readyState >= 2, null, { timeout: 60000 });
      await page.evaluate(async () => { state.player.video.muted = true; await state.player.video.play(); });
      await page.waitForFunction(() => { const video = state.player?.video; return video && video.currentTime > 1 && video.getVideoPlaybackQuality().totalVideoFrames > 0 && video.webkitAudioDecodedByteCount > 0; }, null, { timeout: 45000 });
      report.video = await page.evaluate(() => { const video = state.player.video; video.pause(); return { alias: state.player.release.alias, episode: state.player.episode.number, quality: document.querySelector('#quality-select').value, width: video.videoWidth, height: video.videoHeight, decodedFrames: video.getVideoPlaybackQuality().totalVideoFrames, audioDecodedBytes: video.webkitAudioDecodedByteCount }; });
      report.video.readyMs = Date.now() - started;
      assert.equal(report.video.quality, '720');
      assert.equal(report.video.width, 1280);
      assert.equal(report.video.height, 720);
      await page.screenshot({ path: path.join(ROOT, 'verification', `${tunnel.provider}-video-playing.png`) });
      check('AniLibria Frieren plays episode 1 in 720p with decoded video and audio');
    } finally { await context.close(); }
  }
  assert.deepEqual(report.browserErrors, []);
  report.success = true;
} catch (error) { report.success = false; report.error = error.stack; console.error(error); process.exitCode = 1; }
finally {
  await browser.close();
  report.finishedAt = new Date().toISOString();
  const name = process.env.SKIP_VIDEO === '1' ? `${tunnel.provider}-home-baseline.json` : `${tunnel.provider}-video-report.json`;
  await writeFile(path.join(ROOT, 'verification', name), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ report: name, success: report.success, assets: report.assets, home: report.home, video: report.video }));
}
