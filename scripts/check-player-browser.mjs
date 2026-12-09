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
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'ru-RU' });
const page = await context.newPage();
page.on('pageerror', error => report.browserErrors.push(error.message));
page.on('console', message => { if (message.type() === 'error') report.consoleErrors.push(message.text()); });
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`OK ${name}`); };
const videoReady = () => page.waitForFunction(() => state.player?.video.readyState >= 3 && state.player.video.currentTime > 2, null, { timeout: 60_000 });
const snapshot = name => page.screenshot({ path: path.join(output, name), fullPage: true, animations: 'disabled' });

try {
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.documentElement.dataset.appReady === 'true');
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.evaluate(() => document.fonts.check('16px Onest')), true);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).fontSize), '16px');
  assert.doesNotMatch(await page.locator('body').innerText(), /AnimeVost/);
  await snapshot('v2-desktop-home.png');
  const allowed = (await context.request.get(`${base}/`)).headers()['content-security-policy'];
  assert.match(allowed, /frame-src 'none'/);
  for (const provider of ['unknown', 'animevost']) {
    assert.equal((await context.request.get(`${base}/data/catalog?provider=${provider}`)).status(), 400);
  }
  for (const provider of ['anidub', 'animevost']) {
    assert.equal((await context.request.get(`${base}/data/release/${provider}-old-title`)).status(), 410);
  }
  assert.equal((await context.request.get(`${base}/data/embed-status?alias=old&episode=1`)).status(), 404);
  check('Onest typography, canonical catalog routes and CSP without embedded players');

  await page.goto(`${base}/#/watch/sousou-no-frieren?episode=1`, { waitUntil: 'domcontentloaded' });
  await page.locator('#anime-video').waitFor();
  await videoReady();
  const playback = await page.evaluate(() => {
    const v = state.player.video;
    return { width: v.videoWidth, height: v.videoHeight, audio: v.webkitAudioDecodedByteCount, frames: v.getVideoPlaybackQuality().totalVideoFrames, nativeControls: v.controls };
  });
  assert.equal(playback.nativeControls, false);
  assert.ok(playback.audio > 0 && playback.frames > 0 && playback.width === 1280);
  assert.equal(await page.locator('iframe').count(), 0);
  await page.locator('.player-frame').hover();
  await snapshot('v2-desktop-player.png');
  check('Custom player decodes real AniLibria 720p video and audio', playback);

  await page.locator('.player-frame').hover();
  await page.waitForFunction(() => !document.querySelector('.player-frame').classList.contains('controls-hidden'));
  if (!await page.locator('#anime-video').evaluate(video => video.paused)) {
    await page.locator('#play-toggle').click();
    await page.waitForFunction(() => state.player.video.paused && document.querySelector('#play-toggle').getAttribute('aria-label') === 'Воспроизвести');
  } else {
    await page.locator('.player-big-play').click();
    await page.waitForFunction(() => !state.player.video.paused);
    await page.locator('#play-toggle').click();
    await page.waitForFunction(() => state.player.video.paused && document.querySelector('#play-toggle').getAttribute('aria-label') === 'Воспроизвести');
  }
  assert.equal(await page.locator('#play-toggle').getAttribute('aria-label'), 'Воспроизвести');
  await page.locator('.player-big-play').click();
  await page.waitForFunction(() => !state.player.video.paused);
  await page.locator('#play-toggle').click();
  await page.locator('.player-frame').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => !state.player.video.paused);
  await page.keyboard.press('Space');
  await page.waitForFunction(() => state.player.video.paused);
  check('Custom play, central play and keyboard pause controls');

  await page.locator('[data-action="subtitle-menu"]').click();
  assert.equal(await page.locator('#subtitle-menu').isVisible(), true);
  await page.locator('#subtitle-file').setInputFiles({
    name: 'ru.srt', mimeType: 'application/x-subrip',
    buffer: Buffer.from('1\n00:00:00,000 --> 00:00:02,000\nПривет, YORU!\n'),
  });
  await page.waitForFunction(() => [...state.player.video.textTracks].some(track => track.label === 'ru'));
  if (!await page.locator('#subtitle-menu').isVisible()) await page.locator('[data-action="subtitle-menu"]').click();
  const subtitleValue = await page.locator('#subtitle-select').evaluate(select => [...select.options].find(option => option.value.startsWith('native:'))?.value);
  assert.ok(subtitleValue);
  await page.locator('#subtitle-select').selectOption(subtitleValue);
  assert.equal(await page.locator('#anime-video').evaluate(video => [...video.textTracks].find(track => track.label === 'ru')?.mode), 'showing');
  await page.locator('#subtitle-menu').waitFor({ state: 'hidden' });
  await page.locator('[data-action="subtitle-menu"]').click();
  await page.locator('#subtitle-select').selectOption('-1');
  assert.equal(await page.locator('#anime-video').evaluate(video => [...video.textTracks].find(track => track.label === 'ru')?.mode), 'disabled');
  check('Local SRT subtitles convert to WebVTT and can be enabled and disabled');

  // A real pointer on the range must seek; this does not set currentTime in the test.
  const timeline = await page.locator('#seek-input').boundingBox();
  const duration = await page.locator('#anime-video').evaluate(v => v.duration);
  // The thumb centre moves within the track minus its 12px diameter.
  await page.mouse.click(timeline.x + 6 + (timeline.width - 12) * (90 / duration), timeline.y + timeline.height / 2);
  await page.waitForFunction(() => Math.abs(state.player.video.currentTime - 90) < 3);
  const before = await page.locator('#anime-video').evaluate(v => v.currentTime);
  await page.locator('.player-frame').focus();
  await page.keyboard.press('ArrowRight');
  assert.ok(Math.abs(await page.locator('#anime-video').evaluate(v => v.currentTime) - before - 10) < 1);
  await page.keyboard.press('ArrowLeft');
  assert.ok(Math.abs(await page.locator('#anime-video').evaluate(v => v.currentTime) - before) < 1);
  assert.match(await page.locator('#current-time').textContent(), /1:/);
  check('Pointer timeline seeking and ±10-second keyboard seeking');

  await page.locator('#speed-select').selectOption('1.5');
  assert.equal(await page.locator('#anime-video').evaluate(v => v.playbackRate), 1.5);
  await page.locator('#mute-toggle').click();
  assert.equal(await page.locator('#anime-video').evaluate(v => v.muted), true);
  await page.locator('#mute-toggle').click();
  assert.equal(await page.locator('#anime-video').evaluate(v => v.muted), false);
  await page.locator('#volume-input').fill('0');
  assert.equal(await page.locator('#anime-video').evaluate(v => v.volume), 0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await videoReady();
  assert.equal(await page.locator('#anime-video').evaluate(v => v.volume), 0);
  assert.equal(await page.locator('#anime-video').evaluate(v => v.playbackRate), 1.5);
  await page.locator('.player-frame').hover();
  await page.locator('#mute-toggle').click();
  assert.equal(await page.locator('#anime-video').evaluate(v => !v.muted && v.volume > 0), true);
  check('Speed, mute and zero volume persist after reload; unmute restores sound');

  await page.locator('#play-toggle').click();
  await page.waitForFunction(() => state.player.video.paused);
  const position = await page.locator('#anime-video').evaluate(v => v.currentTime);
  await page.locator('#quality-select').selectOption('480');
  await page.waitForFunction(() => state.player.video.videoHeight === 480 && state.player.video.readyState >= 3, null, { timeout: 60_000 });
  assert.equal(await page.locator('#anime-video').evaluate(v => v.paused), true);
  assert.ok(Math.abs(await page.locator('#anime-video').evaluate(v => v.currentTime) - position) < 3);
  assert.equal(await page.locator('#anime-video').evaluate(v => v.playbackRate), 1.5);
  await page.locator('#play-toggle').click();
  await page.waitForFunction(() => !state.player.video.paused);
  await page.locator('.player-frame').focus();
  await page.keyboard.press('f');
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('player-frame'));
  assert.equal(await page.locator('.player-controls').isVisible(), true);
  await page.waitForFunction(() => document.querySelector('.player-frame').classList.contains('controls-hidden'), null, { timeout: 6000 });
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.player-controls')).opacity) < 0.1);
  const fullFrame = await page.locator('.player-frame').boundingBox();
  await page.mouse.move(fullFrame.x + 75, fullFrame.y + 70);
  await page.waitForFunction(() => !document.querySelector('.player-frame').classList.contains('controls-hidden'));
  await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.player-controls')).opacity) > 0.9);
  await page.keyboard.press('f');
  await page.waitForFunction(() => !document.fullscreenElement);
  check('Quality change preserves position and speed; fullscreen controls auto-hide and reappear on pointer movement');

  for (const width of [320, 360, 390, 540, 761, 768, 1024, 1100, 1101, 1300, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `page overflow at ${width}`);
    const bounds = await page.locator('.player-control-row').evaluate(row => {
      const box = row.getBoundingClientRect();
      return [...row.children].filter(el => el.getBoundingClientRect().width).map(el => ({ left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right, min: box.left, max: box.right }));
    });
    assert.ok(bounds.every(b => b.left >= b.min - 1 && b.right <= b.max + 1), `controls overflow at ${width}: ${JSON.stringify(bounds)}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.player-frame').hover();
  await snapshot('v2-mobile-player.png');
  check('Custom player controls fit 320–1440px');

  await page.locator('#next-episode').click();
  await page.waitForFunction(() => state.player?.episode.number === 2 && state.player.video.currentTime > 2 && !state.player.video.paused, null, { timeout: 60_000 });
  assert.equal(await page.locator('#player-episode-label').innerText(), 'Серия 2');
  assert.equal(await page.locator('.playlist-episode.active').getAttribute('data-episode'), '2');
  assert.equal(await page.locator('#anime-video').evaluate(v => v.playbackRate), 1.5);
  await page.locator('#auto-next').uncheck();
  await page.evaluate(() => state.player.video.dispatchEvent(new Event('ended')));
  assert.equal(await page.locator('.playlist-episode.active').getAttribute('data-episode'), '2');
  check('Episode controls start real episode 2; speed persists and auto-next can be disabled');

  await page.goto(base, { waitUntil: 'networkidle' });
  await page.evaluate(async () => {
    document.querySelectorAll('.home-grid img').forEach(img => { img.loading = 'eager'; });
    await Promise.all([...document.images].map(img => img.decode().catch(() => {})));
  });
  await snapshot('v2-mobile-home.png');
  assert.equal(await page.evaluate(() => state.player), null);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('.anime-card').first().evaluate(el => getComputedStyle(el).animationName), 'none');
  assert.deepEqual(report.browserErrors, []);
  assert.deepEqual(report.consoleErrors, []);
  check('Leaving playback releases the player; reduced motion and error-free browser session');
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack;
  console.error(error);
  await snapshot('v2-player-failure.png').catch(() => {});
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, 'player-browser-report.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
