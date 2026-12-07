import https from 'node:https';
import { readFile, writeFile } from 'node:fs/promises';
import { rootCertificates } from 'node:tls';
import { chromium } from 'playwright';

const tunnel = JSON.parse(await readFile(new URL('../private/tunnel.json', import.meta.url)));
const ca = [...rootCertificates, await readFile(new URL('../private/localhost-cert.pem', import.meta.url), 'utf8')];
const report = { startedAt: new Date().toISOString(), url: tunnel.url, responses: [], browsers: [] };
const record = entry => { report.responses.push(entry); console.log(JSON.stringify(entry)); };
const checks = ['https://127.0.0.1:4174/health', 'https://26.131.139.79:4174/health', ...['/health', '/', '/application.js'].map(route => tunnel.url + route)];
await Promise.all(checks.map(url => new Promise(resolve => {
  const start = Date.now();
  const req = https.get(url, { ca, timeout: 15_000, headers: { 'Accept-Encoding': 'gzip' } }, res => {
    let bytes = 0;
    res.on('data', chunk => { bytes += chunk.length; });
    res.on('end', () => { record({ url, status: res.statusCode, type: res.headers['content-type'], encoding: res.headers['content-encoding'], bytes, ms: Date.now() - start }); resolve(); });
    res.on('error', error => { record({ url, error: error.message }); resolve(); });
  });
  req.on('timeout', () => req.destroy(new Error('request timeout')));
  req.on('error', error => { record({ url, error: error.message, ms: Date.now() - start }); resolve(); });
})));

const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true });
try {
  for (const slowMobile of [false, true]) {
    const context = await browser.newContext(slowMobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    if (slowMobile) {
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 200 * 1024, uploadThroughput: 75 * 1024, connectionType: 'cellular4g' });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    const started = Date.now();
    await page.goto(tunnel.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if ((await page.title()).includes('pinggy.io')) await page.getByRole('button', { name: 'Enter site', exact: true }).click();
    await page.locator('#hero-title').waitFor({ timeout: 45_000 });
    const firstScreenMs = Date.now() - started;
    await page.waitForFunction(() => typeof state !== 'undefined' && state.view === 'home', null, { timeout: 45_000 });
    const result = {
      profile: slowMobile ? '390px, 1.6 Mbps, 150ms latency, CPU 4x' : 'desktop, unthrottled',
      firstScreenMs,
      interactiveMs: Date.now() - started,
      errors,
      resources: await page.evaluate(() => performance.getEntriesByType('resource').map(entry => ({ name: new URL(entry.name).pathname, ms: Math.round(entry.duration), bytes: entry.transferSize }))),
    };
    report.browsers.push(result);
    console.log(JSON.stringify(result));
    await context.close();
  }
  report.success = report.responses.every(item => item.status === 200) && report.browsers.every(item => !item.errors.length);
} catch (error) {
  report.success = false;
  report.error = error.stack;
  console.error(error);
  process.exitCode = 1;
} finally {
  report.finishedAt = new Date().toISOString();
  await writeFile(new URL('../verification/loading-diagnostics.json', import.meta.url), JSON.stringify(report, null, 2));
  await browser.close();
}
