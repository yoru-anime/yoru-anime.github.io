import test from 'node:test';
import assert from 'node:assert/strict';
import { createMediaRelay } from '../lib/media.mjs';

const relay = createMediaRelay('test-secret');
const base = 'https://cache-rfn.libria.fun/videos/media/ts/9542/1/720/video.m3u8';

test('accepts only signed media URLs from the expected CDN paths', () => {
  const wrapped = relay.wrap(base);
  assert.equal(relay.unwrap(wrapped.slice('/media/'.length)), base);
  assert.equal(relay.unwrap(wrapped.slice('/media/'.length) + 'x'), null);
  assert.equal(createMediaRelay('different-secret').unwrap(wrapped.slice('/media/'.length)), null);
  for (const value of ['http://127.0.0.1:8080/private', 'https://evil.example/video.ts', 'https://libria.fun.evil.example/videos/test', 'https://cache-rfn.libria.fun:444/videos/file.ts', 'https://user:password@cache-rfn.libria.fun/videos/file.ts', 'https://cdn.anilibria.top/api/private']) assert.equal(relay.wrap(value), null);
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
});

test('follows provider CDN redirects and rejects redirects to private or unrelated hosts', async () => {
  const target = 'https://cache1.cache-ru1.libria.fun/videos/media/segment.ts?expires=123';
  const calls = [];
  const response = await relay.fetchUpstream(base, {}, async url => {
    calls.push(url);
    return url === base ? new Response(null, { status: 302, headers: { location: target } }) : new Response('video');
  });
  assert.equal(await response.text(), 'video');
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
