import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildPages } from '../lib/pages.mjs';
import { ROOT } from '../lib/source.mjs';

const site = 'https://yoru-anime.github.io';
const backend = 'https://backend.example';
const directory = await mkdtemp(path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode', 'yoru-analysis-'));
await buildPages({ outputDirectory: directory, deployment: { siteOrigin: site, backendOrigin: backend } });
const home = JSON.parse(await readFile(path.join(ROOT, 'data/home.json'), 'utf8'));
const sources = { 480: '/media/test-480', 720: '/media/test-720' };
const release = { ...home.popular[0], provider: 'anilibria', age: '18+', ageConfirmationRequired: true, members: [], episodes: [1, 2].map(number => ({ number, duration: 1440, name: `Серия ${number}`, sources })) };
const analysis = { status: 'ready', version: 1, key: 'a'.repeat(64), duration: 1440, opening: { startAt: 31.5, endAt: 119.75 }, ending: { startAt: 1290, endAt: 1381.25 }, ads: [{ startAt: 10, endAt: 15, action: 'mute' }, { startAt: 40, endAt: 52.25, action: 'skip' }], subtitles: '/data/subtitles/test.vtt' };
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const report = { checks: [], errors: [] };
const check = label => { report.checks.push(label); console.log(`OK ${label}`); };
const requests = [];
const context = await browser.newContext({ locale: 'ru-RU', viewport: { width: 390, height: 844 } });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2' };
await context.route(`${site}/**`, async route => {
  const pathname = new URL(route.request().url()).pathname;
  if (pathname === '/vendor/hls.min.js') return route.fulfill({ contentType: 'text/javascript', body: `window.Hls = class { static Events = { ERROR:'error', MANIFEST_PARSED:'manifest', FRAG_BUFFERED:'buffer' }; static ErrorTypes = { NETWORK_ERROR:'network', MEDIA_ERROR:'media' }; static isSupported() { return true; } constructor() { this.subtitleTracks=[]; } on() {} loadSource(url) { this.url=url; } attachMedia() {} stopLoad() {} destroy() {} };` });
  const file = path.resolve(directory, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!file.startsWith(`${directory}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) return route.fulfill({ status: 404 });
  return route.fulfill({ path: file, contentType: types[path.extname(file)] || 'application/octet-stream' });
});
await context.route(`${backend}/**`, async route => {
  const req = route.request(), url = new URL(req.url());
  requests.push({ path: url.pathname, age: req.headers()['x-yoru-age'] });
  if (url.pathname === '/account/me') return route.fulfill({ json: { user: null } });
  if (url.pathname === '/account/age-confirm') {
    const body = req.postDataJSON();
    if (Number(body.birthDate.slice(0, 4)) > new Date().getFullYear() - 18) return route.fulfill({ status: 403, json: { error: 'Этот просмотр доступен только с 18 лет.' } });
    return route.fulfill({ json: { token: 'fixture-adult-token', expiresAt: Date.now() + 3600_000 } });
  }
  if (url.pathname.startsWith('/data/release/')) return route.fulfill({ json: release });
  if (url.pathname.startsWith('/data/voices/')) return route.fulfill({ json: url.searchParams.has('provider') ? { voices: [{ provider: url.searchParams.get('provider'), episodes: [1, 2] }] } : { provider: 'dreamcast', sources, opening: null, ending: null } });
  if (url.pathname.startsWith('/data/analysis/')) return route.fulfill({ json: url.pathname.includes('/anilibria/1') ? analysis : { status: 'queued' } });
  if (url.pathname.endsWith('/test.vtt')) return route.fulfill({ contentType: 'text/vtt', body: 'WEBVTT\n\n00:00:03.000 --> 00:00:05.000\nПример распознанной речи.\n' });
  return route.fulfill({ status: 404 });
});
const page = await context.newPage();
page.on('pageerror', error => report.errors.push(error.message));
const ready = () => page.waitForFunction(() => typeof state !== 'undefined' && state.player?.hls && state.player.episode);
async function clock(time, duration = 1440) {
  return page.evaluate(({ time, duration }) => {
    const p = state.player, video = p.video;
    Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => time, set: value => { time = value; } });
    p.loading = false;
    video.dispatchEvent(new Event('timeupdate'));
    hidePlayerStatus();
    return { muted: video.muted, time: video.currentTime };
  }, { time, duration });
}
try {
  await page.goto(`${site}/#/watch/${release.alias}?voice=anilibria`, { waitUntil: 'domcontentloaded' });
  await page.locator('#age-form').waitFor();
  assert.equal(await page.locator('video').count(), 0);
  assert.equal(requests.some(request => request.path.startsWith('/data/analysis/')), false);
  await page.locator('[name=birthDate]').fill(`${new Date().getFullYear() - 10}-01-01`);
  await page.locator('[name=confirmed]').check();
  await page.locator('#age-form button').click();
  await page.locator('#age-error').filter({ hasText: '18 лет' }).waitFor();
  assert.equal(await page.locator('video').count(), 0);
  await page.locator('[name=birthDate]').fill('1990-01-01');
  await page.locator('#age-form button').click();
  await ready();
  await page.waitForFunction(() => state.player.episode.analysis?.status === 'ready' && state.player.analysisTrack);
  assert.equal(requests.filter(request => request.path.startsWith('/data/analysis/')).every(request => request.age === 'fixture-adult-token'), true);
  assert.equal(await page.evaluate(() => new URL(state.player.hls.url).searchParams.get('age')), 'fixture-adult-token');
  check('Age gate prevents media initialization, rejects underage input and supplies the signed confirmation after acceptance');
  const skip = page.locator('[data-action=skip-opening]');
  await clock(60);
  assert.equal(await skip.innerText(), 'Пропустить опенинг');
  await skip.click();
  assert.equal(await page.evaluate(() => state.player.video.currentTime), 119.75);
  await clock(1300);
  assert.equal(await skip.innerText(), 'Пропустить эндинг');
  await skip.click();
  assert.equal(await page.evaluate(() => state.player.video.currentTime), 1381.25);
  assert.equal(await clock(12, 1400).then(result => result.muted), false);
  assert.equal(await skip.isVisible(), false);
  check('Analyzed opening and ending use their exact ends; results with a different duration are ignored');
  await page.evaluate(() => { state.player.video.muted = false; });
  assert.equal((await clock(12)).muted, true);
  assert.equal((await clock(16)).muted, false);
  await page.evaluate(() => { state.player.video.muted = true; });
  await clock(12);
  assert.equal((await clock(16)).muted, true);
  await page.evaluate(() => { state.player.video.muted = false; });
  await clock(12);
  await page.locator('#mute-toggle').click();
  assert.equal((await clock(16)).muted, true);
  await page.evaluate(() => { state.player.video.muted = false; });
  assert.equal((await clock(44)).time, 52.25);
  check('Spoken advertising mutes temporarily, preserves user mute choices and confirmed insertions skip automatically');
  await page.locator('[data-action=subtitle-menu]').click();
  assert.ok(await page.locator('#subtitle-select').innerText().then(text => text.includes('распознано сервером')));
  await page.locator('[data-action=subtitle-menu]').click();
  await clock(12);
  await page.locator('#voice-select').selectOption('dreamcast');
  await page.waitForFunction(() => state.player?.provider === 'dreamcast' && state.player.hls && state.player.episode.analysis?.status === 'queued');
  assert.equal(await page.evaluate(() => state.player.video.muted), false);
  assert.equal(await page.locator('track').count(), 0);
  await clock(60);
  assert.equal(await skip.isVisible(), false);
  check('Studio changes restore sound, remove old subtitles and do not reuse another studio’s analysis');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  assert.equal(await page.locator('#age-form').count(), 0);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('yoru.adult.v1').includes('1990')), false);
  check('Confirmation survives reload in the same tab without storing the date of birth');
  assert.deepEqual(report.errors, []);
  report.success = true;
} catch (error) { report.success = false; report.error = error.stack; console.error(error); process.exitCode = 1; }
finally { await browser.close(); await mkdir(path.join(ROOT, 'verification'), { recursive: true }); await writeFile(path.join(ROOT, 'verification/analysis-browser-report.json'), JSON.stringify(report, null, 2)); }
