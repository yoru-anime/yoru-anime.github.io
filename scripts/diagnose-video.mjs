import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';

const tunnel = JSON.parse(await readFile(new URL('../private/tunnel.json', import.meta.url)));
const base = process.env.SITE_URL || tunnel.url;
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const report = { base, startedAt: new Date().toISOString(), requests: [], events: [], errors: [] };
let page;
try {
  page = await browser.newPage();
  const started = Date.now();
  const requests = new Map();
  const relevant = req => /\/(?:media\/|vendor\/hls|data\/|account\/me|application\.js)/.test(req.url());
  page.on('request', req => { if (relevant(req)) { const pathname = new URL(req.url()).pathname; const item = { id: requests.size, startedMs: Date.now() - started, kind: pathname.startsWith('/media/') ? 'media' : pathname }; requests.set(req, item); report.requests.push(item); } });
  page.on('response', res => { const item = requests.get(res.request()); if (item) Object.assign(item, { status: res.status(), headersMs: Date.now() - started, type: res.headers()['content-type'], bytes: res.headers()['content-length'] }); });
  page.on('requestfinished', req => { const item = requests.get(req); if (item) item.finishedMs = Date.now() - started; });
  page.on('requestfailed', req => { const item = requests.get(req); if (item) Object.assign(item, { failedMs: Date.now() - started, error: req.failure()?.errorText }); });
  page.on('pageerror', error => report.errors.push(error.message));
  await page.addInitScript(() => {
    window.mediaEvents = [];
    for (const type of ['loadstart', 'loadedmetadata', 'canplay', 'play', 'playing', 'pause', 'waiting', 'stalled', 'error']) {
      document.addEventListener(type, event => { if (event.target.tagName === 'VIDEO') window.mediaEvents.push({ type, ms: Math.round(performance.now()), paused: event.target.paused, ready: event.target.readyState, time: event.target.currentTime }); }, true);
    }
  });
  await page.goto(base, { waitUntil: 'load' });
  if ((await page.title()).includes('pinggy.io')) await page.getByRole('button', { name: 'Enter site', exact: true }).click();
  await page.locator('#hero-title').waitFor();
  await page.goto(`${base}/#/watch/sousou-no-frieren?episode=1`, { waitUntil: 'domcontentloaded' });
  await page.locator('#anime-video').waitFor();
  await page.evaluate(() => { document.querySelector('video').muted = true; });
  await page.waitForFunction(() => state.player?.hls, null, { timeout: 15_000 });
  await page.evaluate(() => {
    window.hlsErrors = [];
    state.player.hls.on(Hls.Events.ERROR, (_, data) => window.hlsErrors.push({ ms: Math.round(performance.now()), type: data.type, details: data.details, fatal: data.fatal, response: data.response?.code }));
  });
  await page.waitForFunction(() => document.querySelector('video')?.currentTime > 3, null, { timeout: 90_000 });
  Object.assign(report, await page.evaluate(() => {
    const video = document.querySelector('video');
    return { events: window.mediaEvents, hlsErrors: window.hlsErrors, state: { paused: video.paused, time: video.currentTime, ready: video.readyState, buffered: [...Array(video.buffered.length)].map((_, i) => [video.buffered.start(i), video.buffered.end(i)]), frames: video.getVideoPlaybackQuality().totalVideoFrames, audio: video.webkitAudioDecodedByteCount, error: video.error?.message }, overlayVisible: !document.querySelector('#player-status')?.hidden, overlay: document.querySelector('#player-status')?.innerText };
  }));
} catch (error) { report.error = error.stack; report.page = await page?.locator('body').innerText().catch(() => 'unavailable'); }
finally { await browser.close(); }
report.finishedAt = new Date().toISOString();
await writeFile(new URL('../verification/video-loading-diagnostics.json', import.meta.url), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
