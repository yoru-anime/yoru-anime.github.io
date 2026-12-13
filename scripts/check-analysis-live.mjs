import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';
import { readDeployment } from '../lib/deployment.mjs';
import { ANALYSIS_VERSION } from '../lib/media-analysis.mjs';

const deployment = await readDeployment();
const site = process.env.SITE_URL || deployment.siteOrigin;
const backendIP = process.env.YORU_TEST_BACKEND_IP || '';
if (backendIP && isIP(backendIP) !== 4) throw new Error('YORU_TEST_BACKEND_IP must be an IPv4 address.');
const alias = process.env.YORU_TEST_ALIAS || 'anidub-11781';
const provider = process.env.YORU_TEST_PROVIDER || 'anidub';
const episode = Number(process.env.YORU_TEST_EPISODE || 2);
const alternativeProvider = process.env.YORU_TEST_ALTERNATIVE_PROVIDER || '';
if (alternativeProvider && (!['anilibria', 'dreamcast', 'anidub'].includes(alternativeProvider) || alternativeProvider === provider)) throw new Error('YORU_TEST_ALTERNATIVE_PROVIDER must select a different supported studio.');
const output = path.join(ROOT, 'verification');
await mkdir(output, { recursive: true });
const report = { site, alias, provider, episode, alternativeProvider: alternativeProvider || null, backendIP: backendIP || null, checks: [], errors: [], dataResponses: [], networkErrors: [], startedAt: new Date().toISOString() };
const check = (name, details = {}) => { report.checks.push({ name, ...details }); console.log(`OK ${name}`); };
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', ...(backendIP ? [`--host-resolver-rules=MAP ${new URL(deployment.backendOrigin).hostname} ${backendIP}`] : [])] });
const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
page.on('pageerror', error => report.errors.push(error.message));
page.on('response', response => {
  const url = new URL(response.url());
  if (url.pathname.startsWith('/data/')) report.dataResponses.push({ path: url.pathname, status: response.status() });
});
page.on('requestfailed', request => {
  const url = new URL(request.url());
  report.networkErrors.push({ path: url.pathname.startsWith('/media/') ? '/media/[signed]' : url.pathname, error: request.failure()?.errorText });
});
try {
  await page.goto(`${site}/#/watch/${encodeURIComponent(alias)}?episode=${episode}&voice=${encodeURIComponent(provider)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#age-form') || typeof state !== 'undefined' && state.player?.hls, null, { timeout: 50_000 });
  if (await page.locator('#age-form').count()) {
    assert.equal(await page.locator('video').count(), 0);
    await page.locator('[name=birthDate]').fill('1990-01-01');
    await page.locator('[name=confirmed]').check();
    await page.locator('#age-form button').click();
  }
  await page.waitForFunction(expected => {
    const p = state.player, v = p?.video;
    return p?.provider === expected && !p.loading && v?.readyState >= 3 && v.videoWidth > 0 && v.webkitAudioDecodedByteCount > 0;
  }, provider, { timeout: 90_000 });
  await page.evaluate(() => state.player.video.pause());
  const analysis = await page.evaluate(async () => {
    const p = state.player;
    const data = await requestVoice(p, `/data/analysis/${encodeURIComponent(p.release.alias)}/${p.provider}/${p.episode.number}`);
    return { ...data, playbackDuration: p.video.duration };
  });
  report.analysis = analysis;
  assert.equal(analysis.status, 'ready', 'The real episode must finish server preprocessing before this check.');
  assert.equal(analysis.version, ANALYSIS_VERSION);
  assert.ok(Math.abs(analysis.duration - analysis.playbackDuration) <= 1, 'Server media and real playback durations differ.');
  check('Saved analysis matches the selected studio, episode and actual decoded duration', { key: analysis.key, duration: analysis.duration, playbackDuration: analysis.playbackDuration });
  await page.evaluate(async () => {
    const p = state.player;
    p.episode.analysis = null;
    clearMediaAnalysis(p);
    await loadMediaAnalysis(p);
  });
  if (analysis.subtitles) {
    await page.waitForFunction(() => state.player.analysisTrack);
    await page.evaluate(() => { state.player.analysisTrack.track.mode = 'hidden'; });
    await page.waitForFunction(() => state.player.analysisTrack?.track.cues?.length > 0, null, { timeout: 20_000 });
    const subtitles = await page.evaluate(async () => {
      const p = state.player;
      const response = await backendFetch(p.episode.analysis.subtitles);
      const cues = p.analysisTrack.track.cues;
      return { status: response.status, count: cues.length, first: cues[0]?.text,
        lastEnd: cues[cues.length - 1]?.endTime,
        longestCue: Math.max(...[...cues].map(cue => cue.endTime - cue.startTime)) };
    });
    assert.equal(subtitles.status, 200);
    assert.ok(subtitles.lastEnd <= analysis.playbackDuration + 1);
    assert.ok(subtitles.longestCue <= 8.1, 'Generated subtitles must not persist through long pauses or music.');
    check('The browser loads real generated VTT subtitles within this video timeline', subtitles);
    if (await page.evaluate(() => state.player.ageProtected)) {
      const withoutConfirmation = await page.evaluate(async () => (await fetch(backendURL(state.player.episode.analysis.subtitles))).status);
      assert.equal(withoutConfirmation, 403);
      check('Protected generated subtitles reject access without the signed adulthood confirmation');
    }
  }
  const mute = analysis.ads.find(ad => ad.action === 'mute');
  if (mute) {
    await page.evaluate(time => { state.player.video.muted = false; state.player.video.currentTime = time; }, (mute.startAt + mute.endAt) / 2);
    await page.waitForFunction(() => !state.player.video.seeking && state.player.video.muted && state.player.adMute, null, { timeout: 20_000 });
    await page.evaluate(time => { state.player.video.currentTime = time; }, Math.min(analysis.playbackDuration - 1, mute.endAt + 1));
    await page.waitForFunction(() => !state.player.video.seeking && !state.player.video.muted && !state.player.adMute, null, { timeout: 20_000 });
    check('A real recognized advertising phrase mutes and the original sound state returns afterward', mute);
  }
  for (const ad of analysis.ads.filter(ad => ad.action === 'skip')) {
    await page.evaluate(time => { state.player.video.muted = false; state.player.video.currentTime = time; }, (ad.startAt + ad.endAt) / 2);
    await page.waitForFunction(end => !state.player.video.seeking && Math.abs(state.player.video.currentTime - end) < .3, ad.endAt, { timeout: 20_000 });
    assert.equal(await page.evaluate(() => state.player.video.muted), false);
    check('A confirmed real advertising insertion seeks to its saved end', ad);
  }
  for (const type of ['opening', 'ending']) {
    const marker = analysis[type];
    if (!marker) continue;
    await page.evaluate(time => { state.player.video.currentTime = time; }, (marker.startAt + marker.endAt) / 2);
    const button = page.locator('[data-action=skip-opening]');
    await button.waitFor();
    await button.click();
    await page.waitForFunction(end => Math.abs(state.player.video.currentTime - end) < .3, marker.endAt, { timeout: 20_000 });
    check(`The real ${type} button seeks exactly to the analyzed end`, marker);
  }
  if (alias === 'anidub-11781' && episode === 2 && provider === 'anidub') {
    assert.ok(analysis.ads.some(ad => ad.action === 'skip' && ad.startAt === 0 && ad.endAt > 29 && ad.endAt < 31), 'This fixture has a confirmed separate pre-roll.');
    assert.ok(analysis.ads.some(ad => ad.action === 'mute' && ad.startAt >= 108 && ad.startAt < 112 && ad.endAt > 116 && ad.endAt < 120), 'The independently spoken promotion during the opening must be muted to its recognized end.');
    assert.ok(!analysis.ads.some(ad => ad.action === 'skip' && ad.startAt < 1500 && ad.endAt > 1480), 'A promotional banner over the story must never turn its scene into an advertising skip.');
    assert.ok(analysis.opening && analysis.opening.startAt >= 30 && analysis.opening.endAt > 119 && analysis.opening.endAt < 122, 'The matching opening must end before the first story scene.');
    await page.evaluate(() => { state.player.video.muted = false; state.player.video.currentTime = 1490; });
    await page.waitForFunction(() => !state.player.video.seeking && Math.abs(state.player.video.currentTime - 1490) < .3, null, { timeout: 20_000 });
    if (!analysis.ads.some(ad => ad.action === 'mute' && ad.startAt <= 1490 && ad.endAt > 1490)) {
      assert.equal(await page.evaluate(() => state.player.video.muted || Boolean(state.player.adMute)), false);
    }
    check('The late visual banner preserves its actual story scene and applies only confirmed speech muting');
  }
  const alternative = await page.locator('#voice-select option:enabled').evaluateAll((options, { provider, requested }) => options.find(option => requested ? option.value === requested : option.value !== provider)?.value, { provider, requested: alternativeProvider });
  if (alternativeProvider) assert.equal(alternative, alternativeProvider, 'The requested alternative studio must be available for the selected episode.');
  if (alternative) {
    await page.locator('#voice-select').selectOption(alternative);
    await page.waitForFunction(expected => state.player?.provider === expected && !state.player.loading && state.player.video.readyState >= 3 && state.player.video.videoWidth > 0, alternative, { timeout: 90_000 });
    const switched = await page.evaluate(() => ({ provider: state.player.provider, key: state.player.episode.analysis?.key, muted: state.player.video.muted, subtitles: state.player.analysisTrack?.src }));
    assert.notEqual(switched.key, analysis.key);
    assert.equal(switched.muted, false);
    check('Switching the real studio restores sound and isolates the previous analysis', switched);
  }
  assert.deepEqual(report.errors, []);
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack;
  report.page = await page.evaluate(() => ({ route: location.hash, text: document.querySelector('#main')?.innerText,
    player: typeof state !== 'undefined' && state.player ? { provider: state.player.provider, loading: state.player.loading,
      readyState: state.player.video.readyState, mediaError: state.player.video.error?.message } : null })).catch(() => null);
  await page.screenshot({ path: path.join(output, 'analysis-live-failure.png'), fullPage: true }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, 'analysis-live-report.json'), JSON.stringify(report, null, 2));
}
