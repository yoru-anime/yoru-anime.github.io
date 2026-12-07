import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';

const secureBase = process.env.SITE_URL || 'https://127.0.0.1:4174';
const oldBase = process.env.OLD_SITE_URL || 'http://127.0.0.1:4173';
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', headless: true });
const report = { success: false, checks: [], errors: [] };
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push(error.message));
  const release = { alias: 'gotoubun-no-hanayome', name: 'Пять невест', provider: 'anilibria', voice: 'AniLibria', genres: [], type: 'ТВ', poster: '', total: 12 };
  const oldLibrary = { favorites: [release], history: { [release.alias]: { release, episode: 3, position: 42, duration: 1446, updatedAt: Date.now() } } };
  await context.addInitScript(({ oldBase, secureBase, release, oldLibrary }) => {
    if (location.origin === oldBase) {
      localStorage.setItem('yoru.library.v1', JSON.stringify(oldLibrary));
      localStorage.setItem('yoru.settings.v1', JSON.stringify({ quality: '480', volume: 0.4, autoNext: false }));
    } else if (location.origin === secureBase && !localStorage.getItem('yoru.library.v1')) {
      localStorage.setItem('yoru.library.v1', JSON.stringify({ favorites: [{ ...release, alias: 'sousou-no-frieren', name: 'Фрирен' }], history: {} }));
    }
  }, { oldBase, secureBase, release, oldLibrary });
  await page.goto(`${oldBase}/#/history`);
  await page.waitForURL(`${secureBase}/#/history`);
  await page.locator('.history-item').waitFor();
  const result = await page.evaluate(() => ({ library: state.library, settings: state.settings, url: location.href }));
  assert.equal(result.library.favorites.length, 2);
  assert.equal(result.library.history[release.alias].position, 42);
  assert.equal(result.library.history[release.alias].episode, 3);
  assert.equal(result.settings.quality, '480');
  assert.equal(result.settings.volume, 0.4);
  assert.equal(result.settings.autoNext, false);
  assert.deepEqual(report.errors, []);
  report.checks.push('HTTP guest history and settings move to HTTPS', 'Existing HTTPS favorites remain in the merged collection', 'The original route is restored and migration data leaves the address');
  const unsafe = { library: { favorites: [{ ...release, alias: 'unsafe-metadata', total: '<img src=x onerror=alert(1)>', rating: '<b>bad</b>', genres: 'bad' }, { ...release, alias: '../../secret' }], history: {} }, route: '/favorites' };
  const unsafePage = await context.newPage();
  unsafePage.on('pageerror', error => report.errors.push(error.message));
  await unsafePage.goto(`${secureBase}/#/_upgrade?${new URLSearchParams({ data: JSON.stringify(unsafe) })}`);
  await unsafePage.waitForURL(`${secureBase}/#/favorites`);
  await unsafePage.locator('.anime-card').first().waitFor();
  const sanitized = await unsafePage.evaluate(() => state.library.favorites.find(item => item.alias === 'unsafe-metadata'));
  assert.equal(sanitized.total, 0);
  assert.equal(sanitized.rating, 0);
  assert.deepEqual(sanitized.genres, []);
  assert.equal(await unsafePage.evaluate(() => state.library.favorites.some(item => item.alias === '../../secret')), false);
  assert.deepEqual(report.errors, []);
  report.checks.push('Migration rejects invalid aliases and sanitizes numeric metadata');
  report.success = true;
  console.log(JSON.stringify(report));
} catch (error) { report.error = error.stack; console.error(error); process.exitCode = 1; }
finally { await writeFile(path.join(ROOT, 'verification', 'upgrade-browser-report.json'), JSON.stringify(report, null, 2)); await browser.close(); }
