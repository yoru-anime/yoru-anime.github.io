import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const cacheDirectory = await mkdtemp(path.join(os.tmpdir(), 'yoru-catalog-test-'));
process.env.YORU_CACHE_DIR = cacheDirectory;
after(() => rm(cacheDirectory, { recursive: true, force: true }));
const { getCatalog, getRelease, mergeCatalogs, normalizeDream, parseAniDubCatalog } = await import('../lib/catalog.mjs');
const { getVoiceEpisode, getVoiceOptions } = await import('../lib/voices.mjs');
const { createVoiceContext } = await import('../lib/voice-context.mjs');

const item = (alias, provider, overrides = {}) => ({ alias, provider, name: 'История', english: 'Fixture Series', year: 2026, type: 'ТВ', rating: 8, ...overrides });

test('independent discovery retains studio-only titles and surviving catalogs during an outage', async () => {
  const calls = [];
  const loaders = {
    anilibria: async options => { calls.push(['anilibria', options]); throw new Error('offline'); },
    dreamcast: async options => { calls.push(['dreamcast', options]); return { items: [item('dreamcast-2', 'dreamcast')], total: 1, pages: 1 }; },
    anidub: async options => { calls.push(['anidub', options]); return { items: [item('anidub-3', 'anidub', { name: 'Другое', english: 'Different Title' })], total: 33, pages: 2 }; },
  };
  const result = await getCatalog({ search: 'История', page: '2' }, { loaders });
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([, options]) => options.search === 'История' && options.page === 2));
  assert.deepEqual(result.items.map(item => item.alias), ['dreamcast-2', 'anidub-3']);
  assert.equal(result.pages, 2);
  assert.deepEqual(result.sources.map(source => source.status), ['unreachable', 'available', 'available']);
  calls.length = 0;
  await getCatalog({ provider: 'dreamcast' }, { loaders });
  assert.deepEqual(calls.map(([provider]) => provider), ['dreamcast']);
  for (const provider of ['constructor', '__proto__', 'studioband']) await assert.rejects(() => getCatalog({ provider }, { loaders }), error => error.status === 400);
  await assert.rejects(() => getCatalog({ provider: 'anilibria' }, { loaders }), /не отвечают/);
});

test('deduplication keeps studio identities and separates seasons, films, years and conflicting anime IDs', () => {
  const first = item('fixture', 'anilibria', { animeId: 42 });
  const same = item('dreamcast-1', 'dreamcast', { english: 'Fixture Series', name: 'Другое название' });
  const result = mergeCatalogs([{ items: [first] }, { items: [same, item('dreamcast-2', 'dreamcast', { season: 2 }), item('dreamcast-3', 'dreamcast', { type: 'Фильм' }), item('dreamcast-4', 'dreamcast', { year: 2025 })] }, { items: [item('anidub-5', 'anidub', { animeId: 43 })] }]);
  assert.equal(result.length, 5);
  assert.deepEqual(result[0].catalogSources, [{ provider: 'anilibria', alias: 'fixture' }, { provider: 'dreamcast', alias: 'dreamcast-1' }]);
  assert.equal(mergeCatalogs([{ items: [first, { ...first, alias: 'another-same-provider' }] }]).length, 2);
});

test('AniDUB cards accept additional CSS classes, preserve film identity and exclude unrelated links and dramas', () => {
  const card = (id, title, category = 'Аниме сериалы') => `<a class="th-in" href="https://anidub.com/${id}-fixture.html"><img src="https://anidub.com/uploads/poster.jpg"><div class="th-title nowrap">${title}</div><div class="th-subtitle"><span>2 сезон</span><a href="/xfsearch/year/2026/">2026</a><span>${category}</span></div></a></div>`;
  const parsed = parseAniDubCatalog(`<div id="dle-content">найдено 65 ответов${card(1, 'История / Fixture Series [12 из 12]')}${card(2, 'Фильм / Fixture [Movie]', 'Аниме Фильмы')}${card(3, 'Дорама', 'Дорамы')}${card(4, 'Other').replace('https://anidub.com/4-', 'https://evil.example/4-')}`, 2, true);
  assert.deepEqual(parsed.items.map(item => item.alias), ['anidub-1', 'anidub-2']);
  assert.equal(parsed.items[0].english, 'Fixture Series');
  assert.equal(parsed.items[0].season, 2);
  assert.equal(parsed.items[1].type, 'Фильм');
  assert.match(parsed.items[1].english, /\[Movie\]/);
  assert.equal(parsed.pages, 3);
});

test('Dream Cast catalog, signed studio identity and episode resolution work without any AniLibria release', async t => {
  const dream = { id: 999001, russian: 'Самостоятельная история', original: 'Independent Fixture', dateissue: 2026, url: '/home/release/999001-independent-fixture', type: 'TV', currentSeries: 2, series: 2, image: '//cache.dreamerscast.com/releases/999001/poster.webp' };
  const master = 'https://play.dreamerscast.com/hls/independent-fixture/master.m3u8';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const url = new URL(value); calls.push(url.href);
    assert.ok(!url.hostname.includes('libria') && !url.hostname.includes('liberty'));
    if (url.pathname === '/') {
      assert.equal(options.method, 'POST');
      return new Response(JSON.stringify({ count: 1, releases: [dream] }));
    }
    if (url.pathname.startsWith('/home/release/')) return new Response(`<div class="postItem"><h3>${dream.russian} / ${dream.original}</h3></div><a href="/?dateissue=2026">2026</a><script>let list = atob("${Buffer.from([master, master.replace('fixture', 'fixture-two')].join('||||')).toString('base64')}")</script>`);
    return new Response('#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n720.m3u8');
  });
  assert.equal(normalizeDream({ ...dream, url: 'https://evil.example/home/release/999001-independent-fixture' }), null);
  const result = await getCatalog({ provider: 'dreamcast', search: 'Самостоятельная' });
  assert.equal(result.items[0].alias, 'dreamcast-999001');
  const release = await getRelease(result.items[0].alias);
  assert.deepEqual(release.episodes.map(episode => episode.number), [1, 2]);
  assert.deepEqual(release.episodes[0].sources, {});
  const contexts = createVoiceContext('fixture');
  const context = contexts.read(contexts.issue(release).voiceContext, release.alias);
  assert.equal(context.provider, 'dreamcast');
  assert.equal(context.studioEpisodes, undefined);
  const voice = await getVoiceOptions(context, 'dreamcast');
  assert.deepEqual(voice.voices[0].episodes, [1, 2]);
  const episode = await getVoiceEpisode(context, 'dreamcast', 2);
  assert.equal(episode.sources[720], master.replace('fixture', 'fixture-two').replace('master.m3u8', '720.m3u8'));
  await assert.rejects(() => getVoiceEpisode(context, 'dreamcast', 3), error => error.status === 404);
  await assert.rejects(() => getVoiceEpisode({ ...context, restriction: true }, 'dreamcast', 1), error => error.status === 403);
  assert.ok(calls.length >= 3);
});

test('independent AniDUB release verifies the page ID and requires an identified AniDUB player asset', async t => {
  const asset = `/s3/${'c'.repeat(32)}`;
  t.mock.method(globalThis, 'fetch', async value => {
    const url = new URL(value);
    assert.ok(!url.hostname.includes('libria') && !url.hostname.includes('liberty'));
    if (url.hostname === 'www.anidub.com') {
      const id = url.searchParams.get('newsid');
      return new Response(`<meta property="og:url" content="https://anidub.com/${id === '999002' ? id : '1'}-fixture.html"><meta property="og:title" content="Аниме 2 сезон 1 серия смотреть онлайн"><div class="fright fx-1"><h1>Аниме</h1><h3>Anime Fixture</h3><h4>Сезон 2, серии 1 из 12</h4><div class="fmeta"><a href="/xfsearch/year/2026/">2026</a>Аниме Ongoing</div><iframe src="https://player.ladonyvesna2005.info/index.php?v=${asset}&playlist"></iframe>`);
    }
    return new Response(`window.PLAYER_CONTEXT = ${JSON.stringify({ episodes: [{ label: '1 серия', link: asset }] })};\n{"asset_name":"Anime.AniDub.com.mp4"}`);
  });
  const release = await getRelease('anidub-999002');
  assert.equal(release.provider, 'anidub');
  assert.equal(release.name, 'Аниме');
  assert.equal(release.english, 'Anime Fixture');
  assert.equal(release.season, 2);
  assert.equal(release.total, 12);
  assert.deepEqual(release.episodes.map(item => item.number), [1]);
  const contexts = createVoiceContext('fixture');
  const context = contexts.read(contexts.issue(release).voiceContext, release.alias);
  assert.equal(context.season, 2);
  assert.deepEqual((await getVoiceOptions(context, 'anidub')).voices[0].episodes, [1]);
  await assert.rejects(() => getRelease('anidub-999003'), error => error.status === 404);
});
