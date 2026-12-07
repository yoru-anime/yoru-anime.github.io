import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAccounts, hashPassword, verifyPassword, cleanLibrary } from '../lib/accounts.mjs';

test('scrypt uses unique salts and verifies only the right password', async () => {
  const first = await hashPassword('Тестовый длинный пароль');
  const second = await hashPassword('Тестовый длинный пароль');
  assert.notEqual(first, second);
  assert.equal(await verifyPassword('Тестовый длинный пароль', first), true);
  assert.equal(await verifyPassword('Другой длинный пароль', first), false);
  assert.equal(await verifyPassword('Тестовый длинный пароль', 'invalid'), false);
});

test('accounts protect sessions, libraries and password changes', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'yoru-accounts-test-'));
  const filename = path.join(directory, 'accounts.sqlite');
  const accounts = await createAccounts(filename);
  t.after(async () => { accounts.close(); await rm(directory, { recursive: true, force: true }); });
  const password = 'A long test password 2026';
  async function call(route, body, options = {}) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = options.method || (body ? 'POST' : 'GET');
    req.socket = { encrypted: options.encrypted !== false, remoteAddress: options.ip || '127.0.0.1' };
    req.headers = { host: 'localhost:4174', origin: 'https://localhost:4174', 'content-type': 'application/json', 'x-yoru-request': '1', ...options.headers };
    if (options.cookie) req.headers.cookie = options.cookie.split(';')[0];
    if (options.csrf) req.headers['x-csrf-token'] = options.csrf;
    const headers = {};
    const res = { setHeader: (key, value) => { headers[key] = value; } };
    let result;
    try { await accounts.handle(req, res, `/account/${route}`, (_, status, data) => { result = { status, data, headers }; }); }
    catch (error) { result = { status: error.status || 500, data: { error: error.message }, headers }; }
    return result;
  }
  let first, second;
  await t.test('rejects unencrypted and cross-origin registration', async () => {
    assert.equal((await call('register', { username: 'Тестовый', password }, { encrypted: false })).status, 426);
    assert.equal((await call('register', { username: 'Тестовый', password }, { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await call('register', { username: 'Тестовый', password: 'weak' })).status, 400);
  });
  await t.test('registers without exposing password hashes and sets secure cookie', async () => {
    first = await call('register', { username: 'Тестовый', password });
    assert.equal(first.status, 201);
    assert.equal(first.data.user.username, 'Тестовый');
    assert.equal(first.data.user.password_hash, undefined);
    assert.match(first.headers['Set-Cookie'], /^__Host-yoru_session=[a-f0-9]{64}; Path=\/; HttpOnly; Secure; SameSite=Strict;/);
    assert.equal((await call('register', { username: 'тестовый', password })).status, 409);
    second = await call('register', { username: 'Другой', password });
    assert.equal(second.status, 201);
    const db = new DatabaseSync(filename, { readOnly: true });
    const user = db.prepare('SELECT password_hash FROM users WHERE id=?').get(first.data.user.id);
    const sessions = db.prepare('SELECT token_hash FROM sessions').all();
    assert.match(user.password_hash, /^scrypt\$65536\$8\$2\$/);
    assert.ok(sessions.every(session => !first.headers['Set-Cookie'].includes(session.token_hash)));
    db.close();
  });
  await t.test('rejects CSRF and isolates collections between users', async () => {
    const library = { favorites: [{ alias: 'test-anime', name: '<script>name</script>', poster: 'javascript:alert(1)' }], history: {} };
    const cookie = first.headers['Set-Cookie'];
    assert.equal((await call('library', { library, revision: 0 }, { method: 'PUT', cookie })).status, 403);
    assert.equal((await call('library', { library, revision: 0 }, { method: 'PUT', cookie, csrf: 'ы'.repeat(64) })).status, 403);
    const saved = await call('library', { library, revision: 0 }, { method: 'PUT', cookie, csrf: first.data.csrf });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.library.favorites[0].poster, '');
    assert.equal(saved.data.revision, 1);
    const conflict = await call('library', { library: { favorites: [], history: {} }, revision: 0 }, { method: 'PUT', cookie, csrf: first.data.csrf });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.library.favorites.length, 1);
    assert.equal((await call('me', null, { cookie: second.headers['Set-Cookie'] })).data.library.favorites.length, 0);
    assert.equal((await call('library', { library, revision: 0 }, { method: 'PUT', cookie: second.headers['Set-Cookie'], csrf: first.data.csrf })).status, 403);
  });
  await t.test('login rotates sessions and changing password revokes other sessions', async () => {
    assert.equal((await call('login', { username: 'Тестовый', password: 'wrong password here' })).status, 401);
    const another = await call('login', { username: 'Тестовый', password });
    assert.equal(another.status, 200);
    const changed = await call('password', { oldPassword: password, password: 'My new long password 2026' }, { cookie: first.headers['Set-Cookie'], csrf: first.data.csrf });
    assert.equal(changed.status, 200);
    assert.equal((await call('me', null, { cookie: another.headers['Set-Cookie'] })).data.user, null);
    assert.equal((await call('me', null, { cookie: first.headers['Set-Cookie'] })).data.user, null);
    assert.equal((await call('login', { username: 'Тестовый', password })).status, 401);
    assert.equal((await call('me', null, { cookie: changed.headers['Set-Cookie'] })).data.user.username, 'Тестовый');
    assert.equal((await call('logout', {}, { cookie: changed.headers['Set-Cookie'], csrf: changed.data.csrf })).status, 200);
    assert.equal((await call('me', null, { cookie: changed.headers['Set-Cookie'] })).data.user, null);
  });
  await t.test('throttles repeated attempts even for unknown usernames', async () => {
    let final;
    for (let index = 0; index < 9; index++) final = await call('login', { username: 'NoSuchUser', password }, { ip: '26.1.2.3' });
    assert.equal(final.status, 429);
  });
});

test('stored collections reject invalid shapes and unsafe image URLs', () => {
  assert.throws(() => cleanLibrary({ favorites: [], history: [] }));
  const library = cleanLibrary({ favorites: [{ alias: '../../secret', name: 'No' }, { alias: 'safe', name: 'Title', poster: 'https://evil.example/pixel', rating: 100 }], history: {} });
  assert.equal(library.favorites.length, 1);
  assert.equal(library.favorites[0].poster, '');
  assert.equal(library.favorites[0].rating, 10);
});
