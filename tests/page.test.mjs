import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createPage } from '../lib/page.mjs';

const page = await createPage(path.resolve('public'));
const item = { alias: 'safe-title', name: '</script><img src=x onerror=alert(1)>', poster: 'https://cdn.anilibria.top/a.webp', genres: ['Фэнтези'], year: 2023, total: 12, rating: 8.5, description: '<'.repeat(400) };

test('first screen and bootstrap escape source content without executable markup', () => {
  const html = page.render({ featured: item.alias, popular: [item], latest: [item] });
  assert.ok(html.includes('id="hero-title"'));
  assert.ok(html.includes('&lt;/script&gt;&lt;img'));
  assert.ok(!html.includes(item.name));
  const bootstrap = JSON.parse(html.match(/<script id="home-bootstrap" type="application\/json">(.*?)<\/script>/s)[1]);
  assert.equal(bootstrap.popular[0].name, item.name);
  assert.equal(bootstrap.popular[0].description.length, 240);
  assert.ok(!html.includes('rel="stylesheet"'));
});

test('inline styles and startup guard match the strict CSP hashes', () => {
  const html = page.render(null);
  const css = html.match(/<style>(.*?)<\/style>/s)[1];
  const guard = html.match(/<script>(.*?)<\/script>/s)[1];
  const hash = text => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  assert.equal(hash(css), page.styleHash);
  assert.equal(hash(guard), page.scriptHash);
  assert.ok(html.includes('<script src="/application.js" async>'));
});
