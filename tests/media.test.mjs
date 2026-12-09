import test from 'node:test';
import assert from 'node:assert/strict';
import { createMediaRelay, normalizeByteRange } from '../lib/media.mjs';
import { upstreamRequests } from '../lib/admission.mjs';

const relay = createMediaRelay('test-secret');
const base = 'https://cache-rfn.libria.fun/videos/media/ts/9542/1/720/video.m3u8';

test('accepts only signed media URLs from the expected CDN paths', () => {
  const wrapped = relay.wrap(base);
  assert.equal(relay.unwrap(wrapped.slice('/media/'.length)), base);
  assert.equal(relay.unwrap(wrapped.slice('/media/'.length) + 'x'), null);
  assert.equal(createMediaRelay('different-secret').unwrap(wrapped.slice('/media/'.length)), null);
  for (const value of ['http://127.0.0.1:8080/private', 'https://evil.example/video.ts', 'https://libria.fun.evil.example/videos/test', 'https://media.libria.fun/videos/test', 'https://cache-rfn.libria.fun:444/videos/file.ts', 'https://user:password@cache-rfn.libria.fun/videos/file.ts', 'https://cdn.anilibria.top/api/private']) assert.equal(relay.wrap(value), null);
});

test('accepts only one well-formed, bounded HTTP byte range', () => {
  for (const value of [undefined, '', 'bytes=0-5', 'bytes=0-', 'bytes=-500']) assert.notEqual(normalizeByteRange(value), null);
  for (const value of ['bytes=-', 'bytes=0-1,3-4', 'bytes=4-2', 'bytes=-0', 'bytes=9999999999999999-', 'items=0-5']) assert.equal(normalizeByteRange(value), null);
});

test('relays relative segments, encryption keys and nested playlists', () => {
  const result = relay.rewritePlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:10,\nsegment.ts\nquality/list.m3u8\n', base);
  const tokens = [...result.matchAll(/\/media\/([A-Za-z0-9_.-]+)/g)].map(match => match[1]);
  assert.equal(tokens.length, 3);
  assert.deepEqual(tokens.map(token => relay.unwrap(token)), [
    new URL('key.bin', base).href,
    new URL('segment.ts', base).href,
    new URL('quality/list.m3u8', base).href,
  ]);
});

test('rejects upstream responses and playlist URLs outside the media allowlist', () => {
  assert.throws(() => relay.rewritePlaylist('<html>error</html>', base), /не вернул видеоплейлист/);
  assert.throws(() => relay.rewritePlaylist('#EXTM3U\nhttp://127.0.0.1/private', base), /Недопустимый адрес/);
  assert.throws(() => relay.rewritePlaylist(['#EXTM3U', ...Array(30_000).fill('x')].join('\n'), base), /Переписанный видеоплейлист слишком большой/);
});

test('follows provider CDN redirects and rejects redirects to private or unrelated hosts', async () => {
  const target = 'https://cache1.cache-ru1.libria.fun/videos/media/segment.ts?expires=123';
  const calls = [];
  const response = await relay.fetchUpstream(base, {}, async url => {
    calls.push(url);
    return url === base ? new Response(null, { status: 302, headers: { location: target } }) : new Response('video');
  });
  try { assert.equal(await response.text(), 'video'); }
  finally { response.releaseUpstream(); }
  assert.deepEqual(calls, [base, target]);
  for (const target of ['http://127.0.0.1/admin', 'https://evil.example/media']) {
    let count = 0;
    await assert.rejects(() => relay.fetchUpstream(base, {}, async () => {
      count += 1;
      return new Response(null, { status: 302, headers: { location: target } });
    }), /Недопустимое перенаправление/);
    assert.equal(count, 1);
  }
});

test('holds an upstream concurrency slot until the relayed response is consumed', async () => {
  const activeBefore = upstreamRequests.stats().active;
  const response = await relay.fetchUpstream(base, {}, async () => new Response('video'));
  assert.equal(upstreamRequests.stats().active, activeBefore + 1);
  try { assert.equal(await response.text(), 'video'); }
  finally { response.releaseUpstream(); }
  assert.equal(upstreamRequests.stats().active, activeBefore);
});

test('new studios relay only expected video paths and AniDUB encryption keys', () => {
  const master = 'https://cdn2.anivids.link/vod1/s3/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/fhd.mp4/chunk.m3u8?expires=123';
  const key = 'https://player.ladonyvesna2005.info/out.php?nimblesessionid=42&expires=123&md5=signature';
  const text = relay.rewritePlaylist(`#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="${key}"\nn_0.ts?expires=123`, master);
  const targets = [...text.matchAll(/\/media\/([A-Za-z0-9_.-]+)/g)].map(m => relay.unwrap(m[1]));
  assert.deepEqual(targets, [key, new URL('n_0.ts?expires=123', master).href]);
  for (const url of ['https://play.dreamerscast.com/hls/fixture/init.mp4', 'https://thallium.cloud2.solodcdn.com/useruploads/fixture/seg.ts']) assert.ok(relay.wrap(url));
  for (const url of ['https://play.dreamerscast.com/admin', 'https://player.ladonyvesna2005.info/vid.php?v=private', 'https://cdn2.anivids.link/admin', 'https://cloud2.solodcdn.com/private', 'https://cloud2.solodcdn.com.evil.example/useruploads/file']) assert.equal(relay.wrap(url), null);
});

test('sets the appropriate media referer again after a CDN redirect', async () => {
  const target = 'https://thallium.cloud2.solodcdn.com/useruploads/fixture/seg.ts';
  const referers = [];
  const response = await relay.fetchUpstream('https://play.dreamerscast.com/hls/fixture/seg.m4s', {}, async (url, options) => {
    referers.push(options.headers.Referer);
    return url === target ? new Response('video') : new Response(null, { status: 302, headers: { location: target } });
  });
  response.releaseUpstream();
  assert.deepEqual(referers, ['https://dreamerscast.com/', 'https://kodikplayer.com/']);
});

test('retries media connection failures and temporary statuses before streaming while retaining the signed identity and range', async () => {
  let calls = 0, cancelled = false;
  const url = 'https://cdn2.anivids.link/vod2/s3/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/fhd.mp4/n_0_0_0.ts';
  const response = await relay.fetchUpstream(url, { headers: { Range: 'bytes=0-1023' } }, async (value, options) => {
    calls++;
    assert.equal(value, url);
    assert.equal(options.headers.Range, 'bytes=0-1023');
    assert.equal(options.headers['User-Agent'], 'Mozilla/5.0 Yoru/2.0');
    assert.equal(options.headers.Referer, 'https://player.ladonyvesna2005.info/');
    if (calls === 1) throw new TypeError('fetch failed');
    if (calls === 2) return new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 503, headers: { 'retry-after': '0' } });
    return new Response('video segment', { status: 206 });
  });
  try {
    assert.equal(calls, 3);
    assert.equal(cancelled, true);
    assert.equal(response.status, 206);
    assert.equal(await response.text(), 'video segment');
  } finally { response.releaseUpstream(); }
});

test('media retries are bounded and stop after abort without retrying permanent failures', async () => {
  let calls = 0;
  const denied = await relay.fetchUpstream(base, {}, async () => { calls++; return new Response('', { status: 403 }); });
  denied.releaseUpstream();
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(() => relay.fetchUpstream(base, {}, async () => { calls++; throw new TypeError('offline'); }));
  assert.equal(calls, 3);
  calls = 0;
  const controller = new AbortController();
  await assert.rejects(() => relay.fetchUpstream(base, { signal: controller.signal }, async () => { calls++; controller.abort(); throw new TypeError('offline'); }));
  assert.equal(calls, 1);
});
