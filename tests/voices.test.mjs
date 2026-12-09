import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMaster, parseDreamEpisodes, parseAniDubEpisodes, parseKodikEpisodes, decodeKodikSource, titleKey, getVoiceOptions, getVoiceEpisode } from '../lib/voices.mjs';
import { createMediaRelay } from '../lib/media.mjs';

const dream = 'https://play.dreamerscast.com/hls/fixture/master.m3u8';

test('matches spelling differences without merging distinct seasons or specials', () => {
  assert.equal(titleKey('Sousou no Frieren: Season 2'), titleKey('sousou-no-frieren-2'));
  assert.equal(titleKey('Всё &amp; вся'), titleKey('Все & вся'));
  assert.notEqual(titleKey('Sousou no Frieren'), titleKey('Sousou no Frieren 2'));
  assert.notEqual(titleKey('Jujutsu Kaisen 0'), titleKey('Jujutsu Kaisen'));
});

test('keeps actual Dream Cast episode positions and rejects unrelated media', () => {
  const list = [dream, 'https://evil.example/2.m3u8', dream.replace('fixture', 'third')].join('||||');
  const html = `<script>let list = atob("${Buffer.from(list).toString('base64')}"); throw new Error('must not run');</script>`;
  assert.deepEqual(parseDreamEpisodes(html).map(e => e.number), [1, 3]);
  assert.deepEqual(parseDreamEpisodes('<script>arbitrary()</script>'), []);
});

test('reads AniDUB JSON only with an explicitly identified AniDUB asset', () => {
  const link = `/s3/${'a'.repeat(32)}`;
  const context = { episodes: [{ label: '2 серия', link }, { label: '1 серия', link }, { label: '3 серия', link: 'http://127.0.0.1/private' }, { label: 'Опенинг', link }] };
  const html = `window.PLAYER_CONTEXT = ${JSON.stringify(context)};\nwindow.PLAYER_TELEMETRY_CONFIG = {"asset_name":"Test.Rus.AniDub.com.mp4"};`;
  assert.deepEqual(parseAniDubEpisodes(html).map(e => e.number), [1, 2]);
  assert.deepEqual(parseAniDubEpisodes(html.replace('AniDub', 'DifferentStudio')), []);
  assert.deepEqual(parseAniDubEpisodes('window.PLAYER_CONTEXT = (() => { throw 1; })();'), []);
});

test('excludes Kodik episodes supplied by a different translation', () => {
  const hash = 'a'.repeat(32);
  const html = `<div class="serial-series-box"><select>
    <option value="2" data-id="12" data-hash="${hash}" data-other-translation="false">2 серия</option>
    <option value="1" data-id="11" data-hash="${hash}" data-other-translation="true">1 серия</option>
    <option value="3" data-id="13" data-hash="${hash}">3 серия</option>
  </select></div>`;
  assert.deepEqual(parseKodikEpisodes(html).map(e => e.number), [2, 3]);
});

test('parses HLS variants without borrowing a URL from the next variant', () => {
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1920x1080\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n720.m3u8\n#EXT-X-STREAM-INF:RESOLUTION=854x480\nhttps://evil.example/480.m3u8';
  assert.deepEqual(parseMaster(master, dream), { 720: new URL('720.m3u8', dream).href });
  assert.throws(() => parseMaster('<html>unavailable</html>', dream), /видеоплейлист/);
});

test('decoded player URLs still pass the media allowlist', () => {
  assert.equal(decodeKodikSource('//cloud2.solodcdn.com/useruploads/fixture/720.m3u8'), 'https://cloud2.solodcdn.com/useruploads/fixture/720.m3u8');
  assert.equal(decodeKodikSource('https://evil.example/private'), null);
  assert.equal(decodeKodikSource(Buffer.from('http://127.0.0.1/private').toString('base64')), null);
});

test('restricted releases cannot resolve an alternative voice', async () => {
  const release = { restriction: { reason: 'restricted' } };
  assert.equal((await getVoiceOptions(release)).voices.length, 0);
  await assert.rejects(() => getVoiceEpisode(release, 'dreamcast', 1), error => error.status === 403);
});

test('Studio Band retries temporary failures and renews the complete session after an invalid media response', async t => {
  const hash = 'b'.repeat(32);
  const player = `var translationTitle = "Studio Band"; var urlParams = '{"fixture":"session"}'; vInfo.type = 'serial'; vInfo.id = '11'; vInfo.hash = '${hash}';`;
  let searches = 0, sessions = 0, resolutions = 0;
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const url = new URL(value);
    if (url.hostname === 'www.studiobandme.ru' && url.pathname === '/') {
      if (++searches === 1) return new Response('temporarily unavailable', { status: 503, headers: { 'retry-after': '0' } });
      return new Response('<a href="https://www.studiobandme.ru/fixture" class="item-main__title">Fixture (2023)</a>');
    }
    if (url.hostname === 'www.studiobandme.ru') return new Response(`<div data-title-id="123"></div><iframe src="https://kodikplayer.com/serial/11/${hash}/720p"></iframe>`);
    if (url.hostname === 'kodikplayer.com' && url.pathname !== '/ftor') {
      if (!url.searchParams.has('episode')) return new Response(`<option data-media-id="11" data-media-hash="${hash}" data-media-type="serial" data-translation-type="voice" data-title="Studio Band"></option>${player}`);
      sessions++;
      return new Response(player, { headers: { 'set-cookie': `fixture-session=${sessions}; Secure; Path=/` } });
    }
    assert.equal(url.href, 'https://kodikplayer.com/ftor');
    assert.equal(options.headers.Cookie, `fixture-session=${sessions}`);
    assert.equal(options.headers.Origin, 'https://kodikplayer.com');
    assert.equal(options.headers['X-Requested-With'], 'XMLHttpRequest');
    assert.equal(options.body.get('id'), '11');
    if (++resolutions === 1) return new Response('<html>temporary edge response</html>');
    return Response.json({ links: { 720: [{ src: 'https://evil.example/private' }, { src: '//cloud2.solodcdn.com/useruploads/fixture/720.m3u8' }] } });
  });
  const release = { alias: `band-recovery-${Date.now()}`, name: 'Fixture', year: 2023, animeId: 123, episodes: [] };
  const options = await getVoiceOptions(release, 'studioband');
  assert.deepEqual(options.voices.map(item => item.provider), ['studioband']);
  assert.equal(searches, 2, 'A temporary 503 must not remove the studio');
  const episode = await getVoiceEpisode(release, 'studioband', 1);
  assert.equal(episode.sources[720], 'https://cloud2.solodcdn.com/useruploads/fixture/720.m3u8');
  assert.equal(sessions, 2, 'Invalid media JSON requires fresh parameters and cookies');
  assert.equal(resolutions, 2);
});

test('provider lookup does not retry permanent HTTP failures or accept unknown studios', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('', { status: 404 }); });
  const options = await getVoiceOptions({ alias: `missing-studio-${Date.now()}`, english: 'Missing Series' }, 'anidub');
  assert.equal(calls, 1);
  assert.deepEqual(options.unavailable, [{ provider: 'anidub', voice: 'AniDUB', reason: 'unreachable' }]);
  for (const provider of ['unknown', 'constructor', '__proto__']) {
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
