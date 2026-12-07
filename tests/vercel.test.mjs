import test from 'node:test';
import assert from 'node:assert/strict';
import { createVercelAccess, isSecureRequest } from '../lib/hosting.mjs';
import { createMediaRelay } from '../lib/media.mjs';

test('Vercel access requires platform mode, the production host, HTTPS and the platform client IP', () => {
  const environment = { VERCEL: '1', YORU_PUBLIC_ORIGIN: 'https://yoru-api.vercel.app', YORU_DATABASE_URL: 'postgresql://example.invalid/postgres', YORU_MEDIA_SECRET: 'ab'.repeat(32) };
  assert.equal(createVercelAccess({}), null);
  assert.throws(() => createVercelAccess({ VERCEL: '1' }));
  const hosting = createVercelAccess(environment);
  const request = headers => ({ headers: { host: 'yoru-api.vercel.app', 'x-forwarded-proto': 'https', 'x-vercel-forwarded-for': '203.0.113.25', ...headers }, socket: {} });
  for (const [headers, status] of [[{ host: 'evil.example' }, 421], [{ 'x-forwarded-proto': 'https,http' }, 426], [{ 'x-vercel-forwarded-for': '203.0.113.1, 203.0.113.2' }, 403]]) {
    const req = request(headers);
    assert.equal(hosting.check(req).status, status);
    assert.equal(isSecureRequest(req), false);
  }
  const req = request();
  assert.equal(hosting.check(req), null);
  assert.equal(req.yoruHosted.clientAddress, '203.0.113.25');
  assert.equal(isSecureRequest(req), true);
});

test('stable media signing lets another serverless instance open cached release URLs', () => {
  const secret = Buffer.from('cd'.repeat(32), 'hex');
  const first = createMediaRelay(secret);
  const second = createMediaRelay(secret);
  const remote = 'https://cache.libria.fun/videos/media/ts/example/720/segment.ts';
  const signed = first.wrap(remote).slice('/media/'.length);
  assert.equal(second.unwrap(signed), remote);
  assert.equal(createMediaRelay(Buffer.alloc(32)).unwrap(signed), null);
});
