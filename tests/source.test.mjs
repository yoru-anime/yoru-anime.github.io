import test from 'node:test';
import assert from 'node:assert/strict';
import { stringify } from 'devalue';
import { parsePage, extractCatalog, extractRelease, cached, getRelease, fetchPage } from '../lib/source.mjs';

class Reactive {
  constructor(value) { this.value = value; }
}

function html(value) {
  const data = stringify(new Reactive(value), { ShallowReactive: value => value instanceof Reactive ? value.value : false });
  return `<html><script type="application/json" id="__NUXT_DATA__">${data}</script></html>`;
}

test('reads server-rendered Nuxt data without running scripts', () => {
  const source = `${html({ data: { title: 'Фрирен <script>alert(1)</script>' } })}<script>throw new Error('must not run')</script>`;
  assert.equal(parsePage(source).data.title, 'Фрирен <script>alert(1)</script>');
});

test('reports changed upstream pages instead of inventing catalog data', () => {
  assert.throws(() => extractCatalog('<html>Service unavailable</html>'), /Источник изменил/);
  assert.throws(() => extractCatalog(html({ data: {} })), /Не удалось прочитать каталог/);
});

test('public source follows only trusted anime redirects and bounds redirect loops', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const url = new URL(value); calls.push(url.href);
    assert.equal(options.redirect, 'manual');
    if (url.hostname === 'www.aniliberty.top') return new Response(null, { status: 302, headers: { location: 'https://aniliberty.top/anime/catalog' } });
    return new Response('verified public HTML');
  });
  assert.equal(await fetchPage('/anime/catalog'), 'verified public HTML');
  assert.equal(calls.length, 2);
  calls.length = 0;
  t.mock.method(globalThis, 'fetch', async value => {
    calls.push(new URL(value).href);
    return new Response(null, { status: 302, headers: { location: 'https://evil.example/anime/catalog' } });
  });
  await assert.rejects(() => fetchPage('/anime/catalog'), /временно не отвечает/);
  assert.equal(calls.some(url => url.includes('evil.example')), false);
  calls.length = 0;
  t.mock.method(globalThis, 'fetch', async value => {
    calls.push(new URL(value).href);
    return new Response(null, { status: 302, headers: { location: '/anime/catalog' } });
  });
  await assert.rejects(() => fetchPage('/anime/catalog'), /временно не отвечает/);
  assert.equal(calls.length, 16);
});

test('public source reaches the remaining trusted host when the first three are unavailable', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async value => {
    const url = new URL(value); calls.push(url.href);
    return url.hostname === 'anilibria.top' ? new Response('verified remaining host') : new Response(null, { status: 502 });
  });
  assert.equal(await fetchPage('/anime/catalog?search=Frieren'), 'verified remaining host');
  assert.deepEqual(calls, ['www.aniliberty.top', 'aniliberty.top', 'www.anilibria.top', 'anilibria.top'].map(host => `https://${host}/anime/catalog?search=Frieren`));
});

test('normalizes catalog posters, genres and completed series', () => {
  const result = extractCatalog(html({ data: { 'anime:catalog:releases': { total: 1, releases: [{ id: 9542, alias: 'sousou-no-frieren', name: 'Фрирен', nameEnglish: 'Sousou no Frieren', year: 2023, poster: 'https://cdn.anilibria.top/storage/poster.webp', genres: ['Фэнтези'], episodesTotal: 28, rating: { average: 9.4 }, isOngoing: false }] } } }));
  assert.equal(result.total, 1);
  assert.equal(result.items[0].total, 28);
  assert.deepEqual(result.items[0].genres, ['Фэнтези']);
  assert.equal(result.items[0].ongoing, false);
});

test('coerces source-provided year, totals, and episode ordinals to bounded numbers', () => {
  const result = extractCatalog(html({ data: { 'anime:catalog:releases': { total: '<img id="count">', releases: [{ id: 1, alias: 'probe', name: 'Probe', year: '<b id="year">', episodesTotal: '<i id="episodes">' }] } } }));
  assert.equal(result.total, 0);
  assert.equal(result.items[0].year, 0);
  assert.equal(result.items[0].total, 0);
  const release = extractRelease(html({ data: { 'anime:releases:one:probe': { id: 1, alias: 'probe', name: 'Probe', episodes: [{ ordinal: '<img id="ordinal">', name: 'Probe episode' }] } } }), 'probe');
  assert.equal(release.episodes[0].number, 0);
});

test('keeps actual episode order, source restrictions and available qualities', () => {
  const release = extractRelease(html({ data: { 'anime:releases:one:test-anime': {
    id: 1, alias: 'test-anime', name: 'Аниме', genres: [{ name: 'Приключения' }],
    restriction: { reason: 'Unavailable in this region' },
    episodes: [{ id: 'two', ordinal: 2, name: '«Вторая»', hls720: 'https://cache-rfn.libria.fun/videos/2.m3u8' }, { id: 'one', ordinal: 1, name: '«Первая»', hls480: 'https://cache-rfn.libria.fun/videos/1.m3u8' }],
  } } }), 'test-anime');
  assert.deepEqual(release.episodes.map(episode => episode.number), [1, 2]);
  assert.equal(release.episodes[0].name, 'Первая');
  assert.deepEqual(Object.keys(release.episodes[0].sources), ['480']);
  assert.ok(release.restriction);
});

test('missing provider matches expire sooner without discarding a previously successful match on network failure', async t => {
  let time = Date.now(), calls = 0;
  t.mock.method(Date, 'now', () => time);
  const key = `cache-lifetime-${time}-${Math.random()}`;
  const lifetime = value => value.voice ? 30_000 : 2_000;
  const load = async () => { calls++; return { voice: calls === 1 ? null : { provider: 'fixture' } }; };
  assert.equal((await cached(key, load, 30_000, lifetime)).voice, null);
  time += 2_001;
  assert.equal((await cached(key, load, 30_000, lifetime)).voice.provider, 'fixture');
  time += 2_001;
  await cached(key, load, 30_000, lifetime);
  assert.equal(calls, 2);
  time += 30_001;
  const retained = await cached(key, async () => { throw new Error('offline'); }, 30_000, lifetime);
  assert.equal(retained.voice.provider, 'fixture');
  assert.equal(retained.stale, true);
});

test('explicit playback recovery fetches a fresh release instead of reusing its hour-long cache', async t => {
  const alias = `refresh-${Date.now()}`;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return new Response(html({ data: { [`anime:releases:one:${alias}`]: { id: 1, alias, name: 'Fixture', episodes: [{ ordinal: 1, hls720: `https://cache-rfn.libria.fun/videos/signed-${calls}.m3u8` }] } } }));
  });
  assert.match((await getRelease(alias)).episodes[0].sources[720], /signed-1/);
  assert.match((await getRelease(alias)).episodes[0].sources[720], /signed-1/);
  assert.match((await getRelease(alias, { refresh: true })).episodes[0].sources[720], /signed-2/);
  assert.match((await getRelease(alias, { refresh: true })).episodes[0].sources[720], /signed-2/);
  assert.equal(calls, 2);
});
