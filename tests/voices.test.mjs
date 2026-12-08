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

test('AniDUB master, playlist, key and segments use the same identity for signed media', async t => {
  const asset = '/s3/' + 'a'.repeat(32);
  const master = `https://cdn2.anivids.link/vod1${asset}/fhd.mp4/chunk.m3u8?md5=signed`;
  const key = 'https://player.ladonyvesna2005.info/out.php?nimblesessionid=42';
  let identity;
  t.mock.method(globalThis, 'fetch', async (value, options) => {
    const url = new URL(value);
    if (url.hostname === 'www.anidub.com' && url.pathname === '/') return new Response('<a class="th-in" href="https://anidub.com/123-fixture.html"><div class="th-title">Fixture Series</div><a href="/xfsearch/year/2023/">2023</a></a></div>');
    if (url.hostname === 'www.anidub.com') return new Response(`<iframe src="https://player.ladonyvesna2005.info/index.php?v=${asset}&playlist"></iframe>`);
    if (url.pathname === '/index.php') return new Response(`window.PLAYER_CONTEXT = ${JSON.stringify({episodes:[{label:'1 серия',link:asset}]})};\nwindow.PLAYER_TELEMETRY_CONFIG = {"asset_name":"Fixture.Rus.AniDub.com.mp4"};`);
    if (url.pathname === '/vid.php') { identity = options.headers['User-Agent']; return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:RESOLUTION=1280x720\n${master}`); }
    assert.ok(identity);
    assert.equal(options.headers['User-Agent'], identity, 'Signed URLs must retain the identity used to request them');
    assert.equal(options.headers.Referer, 'https://player.ladonyvesna2005.info/');
    if (url.pathname.endsWith('.m3u8')) return new Response(`#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="${key}"\nn_0.ts`);
    return new Response(new Uint8Array(url.pathname === '/out.php' ? 16 : 188));
  });
  const episode = await getVoiceEpisode({alias:`identity-fixture-${Date.now()}`,english:'Fixture Series',year:2023}, 'anidub', 1);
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
