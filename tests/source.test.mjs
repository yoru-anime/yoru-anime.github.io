import test from 'node:test';
import assert from 'node:assert/strict';
import { stringify } from 'devalue';
import { parsePage, extractCatalog, extractRelease } from '../lib/source.mjs';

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
