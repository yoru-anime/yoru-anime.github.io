import test from 'node:test';
import assert from 'node:assert/strict';
import { aniDubIdentity, parseMaster, parseDreamEpisodes, parseAniDubEpisodes, titleKey, sameRelease, getVoiceOptions, getVoiceEpisode } from '../lib/voices.mjs';
import { createMediaRelay } from '../lib/media.mjs';

const dream = 'https://play.dreamerscast.com/hls/fixture/master.m3u8';

test('matches spelling differences without merging distinct seasons or specials', () => {
  assert.equal(titleKey('Sousou no Frieren: Season 2'), titleKey('sousou-no-frieren-2'));
  assert.equal(titleKey('Всё &amp; вся'), titleKey('Все & вся'));
  assert.notEqual(titleKey('Sousou no Frieren'), titleKey('Sousou no Frieren 2'));
  assert.notEqual(titleKey('Jujutsu Kaisen 0'), titleKey('Jujutsu Kaisen'));
  const release = { name: 'История', english: 'Fixture', year: 2026, type: 'ТВ' };
  assert.equal(sameRelease(release, { ...release, english: 'Fixture 2' }), false);
  assert.equal(sameRelease(release, { ...release, type: 'Фильм' }), false);
  assert.equal(sameRelease(release, { ...release, year: 2025 }), false);
  assert.equal(sameRelease(release, { ...release, name: 'Другой перевод' }), true);
});

test('keeps actual Dream Cast episode positions and rejects unrelated media', () => {
  const list = [dream, 'https://evil.example/2.m3u8', dream.replace('fixture', 'third')].join('||||');
  const html = `<script>let list = atob("${Buffer.from(list).toString('base64')}"); throw new Error('must not run');</script>`;
  assert.deepEqual(parseDreamEpisodes(html).map(e => e.number), [1, 3]);
  assert.deepEqual(parseDreamEpisodes('<script>arbitrary()</script>'), []);
});

test('AniDUB identity reads both release layouts and keeps the season outside its SEO title', () => {
  const metadata = '<div class="fmeta fx-row"><a href="/xfsearch/year/2026/">2026</a>Аниме Ongoing</div>';
  const html = `<meta property="og:title" content="История 2 сезон 10 серия смотреть бесплатно"><div class="fright fx-1"><h1>История</h1><h3>Fixture</h3><h4>Сезон 2, серии 10 из 24</h4>${metadata}<div class="fdesc"><h2>Описание смотреть онлайн</h2></div>`;
  assert.deepEqual(aniDubIdentity(html), { name: 'История', english: 'Fixture', season: 2, year: 2026, type: 'ТВ', total: 24 });
  assert.equal(sameRelease(aniDubIdentity(html), { name: 'История', english: 'Fixture', year: 2026, season: 1, type: 'ТВ' }), false);
  const older = `<div class="fright fx-1"><h2>История / Fixture [12 из 12]</h2>${metadata}`;
  assert.deepEqual(aniDubIdentity(older), { name: 'История', english: 'Fixture', season: 1, year: 2026, type: 'ТВ', total: 12 });
});

test('reads AniDUB JSON only with an explicitly identified AniDUB asset', () => {
  const link = `/s3/${'a'.repeat(32)}`;
  const context = { episodes: [{ label: '2 серия', link }, { label: '1 серия', link }, { label: '3 серия', link: 'http://127.0.0.1/private' }, { label: 'Опенинг', link }] };
  const html = `window.PLAYER_CONTEXT = ${JSON.stringify(context)};\nwindow.PLAYER_TELEMETRY_CONFIG = {"asset_name":"Test.Rus.AniDub.com.mp4"};`;
  assert.deepEqual(parseAniDubEpisodes(html).map(e => e.number), [1, 2]);
  assert.deepEqual(parseAniDubEpisodes(html.replace('AniDub', 'DifferentStudio')), []);
  assert.deepEqual(parseAniDubEpisodes('window.PLAYER_CONTEXT = (() => { throw 1; })();'), []);
});

test('parses HLS variants without borrowing a URL from the next variant', () => {
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n720.m3u8\n#EXT-X-STREAM-INF:RESOLUTION=854x480\nhttps://evil.example/480.m3u8';
  assert.deepEqual(parseMaster(master, dream), { 720: new URL('720.m3u8', dream).href });
  assert.throws(() => parseMaster('<html>unavailable</html>', dream), /видеоплейлист/);
});

test('restricted releases cannot resolve an alternative voice', async () => {
  const release = { restriction: { reason: 'restricted' } };
  assert.equal((await getVoiceOptions(release)).voices.length, 0);
  await assert.rejects(() => getVoiceEpisode(release, 'dreamcast', 1), error => error.status === 403);
});

test('resolved episodes retain the selected studio opening and ending markers', async () => {
  const opening = { startAt: 34, endAt: 124 };
  const ending = { startAt: 1300, endAt: 1390 };
  const release = { alias: `libria-markers-${Date.now()}`, provider: 'anilibria', episodes: [
    { number: 1, sources: { 720: 'https://cache.libria.fun/fixture/720.m3u8' }, opening, ending },
    { number: 2, sources: { 720: 'https://cache.libria.fun/fixture/second.m3u8' } },
  ] };
  const marked = await getVoiceEpisode(release, 'anilibria', 1);
  assert.deepEqual(marked.opening, opening);
  assert.deepEqual(marked.ending, ending);
  const unmarked = await getVoiceEpisode(release, 'anilibria', 2);
  assert.equal(unmarked.opening, null);
  assert.equal(unmarked.ending, null);
});

test('AniDUB retries temporary discovery failures and rejects a different year', async t => {
  let searches = 0;
  const asset = '/s3/' + 'b'.repeat(32);
  t.mock.method(globalThis, 'fetch', async value => {
    const url = new URL(value);
    if (url.hostname === 'www.anidub.com' && url.pathname === '/') {
      if (++searches === 1) return new Response('temporarily unavailable', { status: 503, headers: { 'retry-after': '0' } });
      return new Response('<a class="th-in" href="https://anidub.com/123-fixture.html"><div class="th-title">Fixture Series</div><a href="/xfsearch/year/2023/">2023</a></a></div>');
    }
    if (url.hostname === 'www.anidub.com') return new Response(`<iframe src="https://player.ladonyvesna2005.info/index.php?v=${asset}&playlist"></iframe>`);
    return new Response(`window.PLAYER_CONTEXT = ${JSON.stringify({ episodes: [{ label: '1 серия', link: asset }] })};\nwindow.PLAYER_TELEMETRY_CONFIG = {"asset_name":"Fixture.Rus.AniDub.com.mp4"};`);
  });
  const release = { alias: `anidub-recovery-${Date.now()}`, english: 'Fixture Series', year: 2023, episodes: [] };
  const options = await getVoiceOptions(release, 'anidub');
  assert.deepEqual(options.voices.map(item => item.provider), ['anidub']);
  assert.deepEqual(options.voices[0].episodes, [1]);
  assert.equal(options.voices[0].sourceUrl, 'https://anidub.com/123-fixture.html');
  assert.equal(searches, 2, 'A temporary 503 must not remove the studio');
  assert.equal((await getVoiceOptions({ ...release, alias: `${release.alias}-wrong-year`, year: 2024 }, 'anidub')).voices.length, 0);
});

test('provider lookup does not retry permanent HTTP failures or accept unknown studios', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('', { status: 404 }); });
  const options = await getVoiceOptions({ alias: `missing-studio-${Date.now()}`, english: 'Missing Series' }, 'anidub');
  assert.equal(calls, 1);
  assert.deepEqual(options.unavailable, [{ provider: 'anidub', voice: 'AniDUB', reason: 'unreachable' }]);
  for (const provider of ['studioband', 'unknown', 'constructor', '__proto__']) {
    await assert.rejects(() => getVoiceOptions({}, provider), error => error.status === 400);
    await assert.rejects(() => getVoiceEpisode({}, provider, 1), error => error.status === 400);
  }
});

test('AniDUB master, playlist, key and segments use the same identity for signed media', async t => {
  const asset = '/s3/' + 'a'.repeat(32);
  const master = `https://cdn2.anivids.link/vod1${asset}/fhd.mp4/chunk.m3u8?md5=signed`;
  const key = 'https://player.ladonyvesna2005.info/out.php?nimblesessionid=42';
  let identity, resolutions = 0;
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const url = new URL(value);
    if (url.hostname === 'www.anidub.com' && url.pathname === '/') return new Response('<a class="th-in" href="https://anidub.com/123-fixture.html"><div class="th-title">Fixture Series</div><a href="/xfsearch/year/2023/">2023</a></a></div>');
    if (url.hostname === 'www.anidub.com') return new Response(`<iframe src="https://player.ladonyvesna2005.info/index.php?v=${asset}&playlist"></iframe>`);
    if (url.pathname === '/index.php') return new Response(`window.PLAYER_CONTEXT = ${JSON.stringify({episodes:[{label:'1 серия',link:asset}]})};\nwindow.PLAYER_TELEMETRY_CONFIG = {"asset_name":"Fixture.Rus.AniDub.com.mp4"};`);
    if (url.pathname === '/vid.php') {
      identity = options.headers['User-Agent'];
      return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n${++resolutions === 1 ? master.replace('cdn2.', 'cdn5.') : master}`);
    }
    assert.ok(identity);
    assert.equal(options.headers['User-Agent'], identity, 'Signed URLs must retain the identity used to request them');
    assert.equal(options.headers.Referer, 'https://player.ladonyvesna2005.info/');
    if (url.hostname === 'cdn5.anivids.link') return new Response('', { status: 503, headers: { 'retry-after': '0' } });
    if (url.pathname.endsWith('.m3u8')) return new Response(`#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="${key}"\nn_0.ts`);
    return new Response(new Uint8Array(url.pathname === '/out.php' ? 16 : 188));
  });
  const episode = await getVoiceEpisode({alias:`identity-fixture-${Date.now()}`,english:'Fixture Series',year:2023}, 'anidub', 1);
  assert.equal(resolutions, 2, 'An unavailable provider CDN requires a new signed session from vid.php');
  assert.equal(episode.sources[720], master);
  const relay = createMediaRelay('test');
  const response = await relay.fetchUpstream(episode.sources[720]);
  let playlist;
  try { playlist = relay.rewritePlaylist(await response.text(), master); }
  finally { response.releaseUpstream(); }
  const targets = [...playlist.matchAll(/\/media\/([A-Za-z0-9_.-]+)/g)].map(m => relay.unwrap(m[1]));
  assert.equal(targets.length, 2);
  for (const url of targets) {
    const segment = await relay.fetchUpstream(url);
    try { assert.equal(segment.status, 200); }
    finally { segment.releaseUpstream(); }
  }
});
