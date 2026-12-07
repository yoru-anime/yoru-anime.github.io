import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';

const base = process.env.SITE_URL || 'https://127.0.0.1:4174';
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const report = { startedAt: new Date().toISOString(), checks: [], browserErrors: [] };
const check = name => { report.checks.push(name); console.log(`OK ${name}`); };
async function scenario(run) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', error => report.browserErrors.push(error.message));
  try { await run(page); } finally { await context.close(); }
}
async function withoutBootstrap(page) {
  await page.route(`${base}/`, async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/(<script id="home-bootstrap" type="application\/json">).*?(<\/script>)/s, '$1null$2');
    await route.fulfill({ response, body });
  });
}
try {
  await scenario(async page => {
    let allowAccount;
    const account = new Promise(resolve => { allowAccount = resolve; });
    let hlsRequests = 0;
    page.on('request', req => { if (req.url().includes('/vendor/hls.min.js')) hlsRequests++; });
    await page.route('**/account/me', async route => { await account; await route.fulfill({ json: { user: null } }); });
    const started = Date.now();
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.locator('#hero-title').waitFor({ timeout: 3_000 });
    assert.ok(Date.now() - started < 3_000);
    assert.equal(hlsRequests, 0);
    assert.equal(await page.evaluate(() => Boolean(state.account.initializing)), true);
    await page.locator('.hero [data-action="favorite"]').click();
    assert.equal(await page.evaluate(() => state.library.favorites.length), 0);
    allowAccount();
    await page.waitForFunction(() => state.library.favorites.length === 1);
    check('Home opens while account is pending, without downloading HLS; collection edits wait safely');
  });

  await scenario(async page => {
    await withoutBootstrap(page);
    let attempts = 0;
    await page.route('**/data/home', route => ++attempts === 1 ? route.abort('connectionreset') : route.continue());
    await page.goto(base);
    await page.waitForFunction(() => typeof state !== 'undefined' && state.view === 'home');
    assert.equal(attempts, 2);
    check('A dropped data request retries and opens the home page');
  });

  await scenario(async page => {
    await withoutBootstrap(page);
    await page.route('**/data/home', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<h1>Connection interrupted</h1>' }));
    await page.goto(base);
    await page.locator('[data-action="retry-app"]').waitFor();
    assert.equal(await page.locator('.spinner').count(), 0);
    await page.unroute('**/data/home');
    await page.locator('[data-action="retry-app"]').click();
    await page.locator('#hero-title').waitFor();
    await page.waitForFunction(() => state.view === 'home');
    check('An invalid tunnel response shows a working retry instead of a spinner');
  });

  await scenario(async page => {
    await page.route('**/application.js', route => route.abort('connectionreset'));
    await page.goto(base);
    await page.getByRole('button', { name: 'Открыть заново', exact: true }).waitFor({ timeout: 18_000 });
    assert.equal(await page.locator('.spinner').count(), 0);
    await page.unroute('**/application.js');
    await page.getByRole('button', { name: 'Открыть заново', exact: true }).click();
    await page.locator('#hero-title').waitFor();
    check('A failed application download shows a working reload button');
  });

  await scenario(async page => {
    await page.route('**/vendor/hls.min.js', route => route.abort('connectionreset'));
    await page.goto(`${base}/#/watch/sousou-no-frieren?episode=1`);
    await page.locator('[data-action="retry-video"]').waitFor({ timeout: 18_000 });
    assert.match(await page.locator('#player-status').innerText(), /видеоплеер/);
    assert.equal(await page.locator('#player-status .spinner').count(), 0);
    check('A failed video library download shows a retry and leaves the site usable');
  });

  await scenario(async page => {
    const blocked = [];
    let released = false;
    await page.route('**/media/**', route => { if (released) return route.continue(); blocked.push(route); });
    await page.goto(`${base}/#/watch/sousou-no-frieren?episode=1`);
    await page.locator('[data-action="retry-video"]').waitFor({ timeout: 25_000 });
    assert.match(await page.locator('#player-status').innerText(), /20 секунд/);
    assert.equal(await page.locator('#player-status .spinner').count(), 0);
    assert.ok(blocked.length > 0);
    released = true;
    for (const route of blocked) await route.continue().catch(() => {});
    await page.waitForFunction(() => document.querySelector('video')?.currentTime > 1, null, { timeout: 20_000 });
    assert.equal(await page.locator('#player-status').isVisible(), false);
    check('A stalled video offers actions after 20 seconds and recovers when the connection returns');
  });
  assert.deepEqual(report.browserErrors, []);
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack;
  console.error(error);
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await mkdir(path.join(ROOT, 'verification'), { recursive: true });
  await writeFile(path.join(ROOT, 'verification', 'loading-browser-report.json'), JSON.stringify(report, null, 2));
  await browser.close();
}
