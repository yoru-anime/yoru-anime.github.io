import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { request } from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';
import { tunnelState } from '../lib/public-access.mjs';
import { setTimeout } from 'node:timers/promises';

const tunnel = await tunnelState();
if (!tunnel) throw new Error('Сначала запустите публичный туннель через start-yoru.cmd.');
const base = tunnel.url;
const username = `tunnel_check_${randomBytes(6).toString('hex')}`;
const password = randomBytes(24).toString('base64url');
const report = { url: base, provider: tunnel.provider, startedAt: new Date().toISOString(), checks: [], browserErrors: [] };
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true });
const output = path.join(ROOT, 'verification');
await mkdir(output, { recursive: true });
let userId;
const check = name => { report.checks.push(name); console.log(`OK ${name}`); };
async function readThroughTunnel(route, options = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await fetch(`${base}${route}`, { ...options, signal: AbortSignal.timeout(15_000) }); }
    catch (error) { if (attempt === 2) throw error; await setTimeout(300); }
  }
}
try {
  const context = await browser.newContext({ locale: 'ru-RU' });
  const page = await context.newPage();
  page.on('pageerror', error => report.browserErrors.push(error.message));
  await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const hero = page.locator('#hero-title');
  const consentName = tunnel.provider === 'tunnl' ? /^Continue to site$/i : tunnel.provider === 'pinggy' ? /^Enter site$/ : /продолжить|перейти|continue/i;
  const consent = page.getByRole('button', { name: consentName }).first();
  await hero.or(consent).first().waitFor({ state: 'visible', timeout: 45000 });
  if (!await hero.isVisible() && await consent.isVisible()) {
    await consent.click();
    report.browserWarningConfirmed = true;
  }
  await hero.waitFor({ timeout: 45000 });
  assert.equal(new URL(page.url()).origin, base);
  if (report.browserWarningConfirmed) check('The first-visit provider warning continues to YORU');
  assert.equal(await page.evaluate(() => isSecureContext), true);
  check('Public HTTPS opens with a trusted certificate');
  await page.locator('#profile-button').click();
  await page.locator('[data-action="auth-mode"][data-mode="register"]').click();
  await page.locator('#auth-username').fill(username);
  await page.locator('#auth-password').fill(password);
  await page.locator('#auth-form input[name="confirm"]').fill(password);
  await page.locator('#auth-form button[type="submit"]').click();
  await page.locator('.account-banner').waitFor();
  userId = await page.evaluate(() => state.account.user.id);
  assert.ok(userId);
  const cookie = (await context.cookies(base)).find(item => item.name === '__Host-yoru_session');
  assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Strict');
  check('Registration and secure session cookies work through the tunnel');
  await page.goto(base);
  await page.locator('.hero [data-action="favorite"]').click();
  await page.waitForFunction(() => state.account.status === 'saved' && state.library.favorites.length === 1);
  const savedAlias = await page.evaluate(() => state.library.favorites[0].alias);
  const local = await context.newPage();
  local.on('pageerror', error => report.browserErrors.push(error.message));
  await local.goto(`https://127.0.0.1:${tunnel.originPort}`);
  await local.locator('#profile-button').click();
  await local.locator('#auth-username').fill(username);
  await local.locator('#auth-password').fill(password);
  await local.locator('#auth-form button[type="submit"]').click();
  await local.locator('.account-banner').waitFor();
  assert.equal(await local.evaluate(() => state.library.favorites[0]?.alias), savedAlias);
  check('The same account and collection work on public and local addresses');
  const radmin = await context.newPage();
  radmin.on('pageerror', error => report.browserErrors.push(error.message));
  await radmin.goto(`https://26.131.139.79:${tunnel.originPort}`);
  await radmin.locator('#profile-button').click();
  await radmin.locator('#auth-username').fill(username);
  await radmin.locator('#auth-password').fill(password);
  await radmin.locator('#auth-form button[type="submit"]').click();
  await radmin.locator('.account-banner').waitFor();
  assert.equal(await radmin.evaluate(() => state.library.favorites[0]?.alias), savedAlias);
  check('The same account and collection work on Radmin from the tunnel host');
  const rejected = await readThroughTunnel('/account/register', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', 'X-Yoru-Request': '1' }, body: '{}' });
  assert.equal(rejected.status, 403);
  check('Public account changes reject a foreign Origin');
  for (const file of ['/private/accounts.sqlite', '/private/localhost-key.pem', '/private/tunnel.json', '/private/tunnl_ed25519', '/private/tunnl_known_hosts', '/private/public-tunnel.json']) {
    const response = await readThroughTunnel(file);
    assert.equal(response.status, 404);
  }
  check('Database, private key and tunnel configuration stay inaccessible');
  const ca = await readFile(path.join(ROOT, 'private', 'localhost-cert.pem'));
  const forgedHost = await new Promise((resolve, reject) => {
    const req = request(`https://26.131.139.79:${tunnel.originPort}/health`, { ca, servername: 'localhost', headers: { Host: new URL(base).host, 'Cf-Connecting-IP': '203.0.113.42' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
  assert.equal(forgedHost, 421);
  check('Direct Radmin requests cannot impersonate the trusted tunnel');
  assert.deepEqual(report.browserErrors, []);
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack;
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  // Only this script's random temporary account is removed; user accounts are untouched.
  if (userId) {
    const db = new DatabaseSync(path.join(ROOT, 'private', 'accounts.sqlite'));
    try { db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;'); db.prepare('DELETE FROM users WHERE id=? AND username=?').run(userId, username); }
    finally { db.close(); }
  }
  report.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, tunnel.provider === 'tunnl' ? 'tunnl-public-browser-report.json' : 'public-browser-report.json'), JSON.stringify(report, null, 2));
}
