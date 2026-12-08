import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAccounts, hashPassword, verifyPassword, cleanLibrary, readJSON } from '../lib/accounts.mjs';

const testHasher = async password => `test-hash$${createHash('sha256').update(password).digest('hex')}`;
const testVerifier = async (password, encoded) => encoded === await testHasher(password);

async function accountCall(accounts, route, body, options = {}) {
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
  catch (error) { result = { status: error.status || 500, data: { error: error.message }, headers, retryAfter: error.retryAfter }; }
  return result;
}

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
    catch (error) { result = { status: error.status || 500, data: { error: error.message }, headers, retryAfter: error.retryAfter }; }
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
    const originalNow = Date.now;
    Date.now = () => 1_800_000_000_000;
    try {
      for (let index = 0; index < 9; index++) final = await call('login', { username: 'NoSuchUser', password }, { ip: '26.1.2.3' });
    } finally { Date.now = originalNow; }
    assert.equal(final.status, 429);
    assert.equal(final.retryAfter, 900);
  });
});

test('a verified login cannot issue a session after a concurrent password change', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'yoru-login-race-'));
  const filename = path.join(directory, 'accounts.sqlite');
  let verifiedResolve, releaseResolve;
  const verified = new Promise(resolve => { verifiedResolve = resolve; });
  const released = new Promise(resolve => { releaseResolve = resolve; });
  let pauseNext = true;
  const gatedVerifier = async (password, encoded) => {
    const valid = await testVerifier(password, encoded);
    if (password === 'Old password for race test' && pauseNext) {
      pauseNext = false;
      verifiedResolve();
      await released;
    }
    return valid;
  };
  const first = await createAccounts(filename, { passwordHasher: testHasher, passwordVerifier: gatedVerifier });
  const second = await createAccounts(filename, { initializeDatabase: false, passwordHasher: testHasher, passwordVerifier: testVerifier });
  t.after(async () => { await Promise.all([first.close(), second.close()]); await rm(directory, { recursive: true, force: true }); });

  const oldPassword = 'Old password for race test';
  const registered = await accountCall(first, 'register', { username: 'LoginRace', password: oldPassword });
  assert.equal(registered.status, 201);
  const staleLogin = accountCall(first, 'login', { username: 'LoginRace', password: oldPassword });
  await verified;

  const changed = await accountCall(second, 'password', { oldPassword, password: 'Changed password for race' }, { cookie: registered.headers['Set-Cookie'], csrf: registered.data.csrf });
  assert.equal(changed.status, 200);
  releaseResolve();
  const loginResult = await staleLogin;
  assert.equal(loginResult.status, 401);
  assert.equal(loginResult.headers['Set-Cookie'], undefined);
  assert.equal((await accountCall(first, 'me', null, { cookie: registered.headers['Set-Cookie'] })).data.user, null);
  assert.equal((await accountCall(first, 'me', null, { cookie: changed.headers['Set-Cookie'] })).data.user.username, 'LoginRace');
});

test('only one concurrent password change using the same old hash succeeds', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'yoru-password-race-'));
  const filename = path.join(directory, 'accounts.sqlite');
  let hashingResolve, releaseResolve;
  const bothHashing = new Promise(resolve => { hashingResolve = resolve; });
  const released = new Promise(resolve => { releaseResolve = resolve; });
  let waiting = 0;
  const gatedHasher = async password => {
    if (password === 'New password option A' || password === 'New password option B') {
      waiting++;
      if (waiting === 2) hashingResolve();
      await released;
    }
    return testHasher(password);
  };
  const accounts = await createAccounts(filename, { passwordHasher: gatedHasher, passwordVerifier: testVerifier, passwordJobs: 2 });
  t.after(async () => { await accounts.close(); await rm(directory, { recursive: true, force: true }); });

  const oldPassword = 'Original password for race';
  const registered = await accountCall(accounts, 'register', { username: 'PasswordRace', password: oldPassword });
  assert.equal(registered.status, 201);
  const options = { cookie: registered.headers['Set-Cookie'], csrf: registered.data.csrf };
  const changeA = accountCall(accounts, 'password', { oldPassword, password: 'New password option A' }, options);
  const changeB = accountCall(accounts, 'password', { oldPassword, password: 'New password option B' }, options);
  await bothHashing;
  releaseResolve();
  const results = await Promise.all([changeA, changeB]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 401]);
  const winner = results.find(result => result.status === 200);
  assert.equal((await accountCall(accounts, 'me', null, { cookie: registered.headers['Set-Cookie'] })).data.user, null);
  assert.equal((await accountCall(accounts, 'me', null, { cookie: winner.headers['Set-Cookie'] })).data.user.username, 'PasswordRace');
});

test('public data rate limits are durable, distinct for voices, and report retry time', async t => {
  const accounts = await createAccounts(':memory:', { passwordHasher: testHasher });
  t.after(() => accounts.close());
  const originalNow = Date.now;
  Date.now = () => 1_800_000_000_000;
  const req = ip => ({ headers: {}, socket: { remoteAddress: ip } });
  try {
    for (let index = 0; index < 30; index++) await accounts.limitPublicData(req('192.0.2.30'), { voices: true });
    await assert.rejects(accounts.limitPublicData(req('192.0.2.30'), { voices: true }), error => error.status === 429 && error.retryAfter === 60);
    for (let index = 0; index < 120; index++) await accounts.limitPublicData(req('192.0.2.31'));
    await assert.rejects(accounts.limitPublicData(req('192.0.2.31')), error => error.status === 429 && error.retryAfter === 60);
  } finally { Date.now = originalNow; }
});

test('public traffic periodically removes expired rate-limit identities', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'yoru-rate-limit-cleanup-'));
  const filename = path.join(directory, 'accounts.sqlite');
  const accounts = await createAccounts(filename, { passwordHasher: testHasher });
  const observer = new DatabaseSync(filename);
  t.after(async () => { observer.close(); await accounts.close(); await rm(directory, { recursive: true, force: true }); });
  observer.prepare('INSERT INTO rate_limits VALUES (?, ?, ?)').run('stale-client', Date.now() - 24 * 60 * 60_000 - 1, 1);
  await accounts.limitPublicData({ headers: {}, socket: { remoteAddress: '192.0.2.99' } });
  assert.equal(observer.prepare('SELECT COUNT(*) AS count FROM rate_limits WHERE key=?').get('stale-client').count, 0);
});

test('readJSON rejects oversized declared bodies before reading the stream', async () => {
  const req = Readable.from([Buffer.from('{"ok":true}')]);
  req.headers = { 'content-type': 'application/json', 'content-length': '101' };
  await assert.rejects(readJSON(req, 100), error => error.status === 413);
  assert.equal(req.readableDidRead, false);
});

test('SQL-looking credentials remain data and cannot bypass or modify another account', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'yoru-sql-probe-'));
  const filename = path.join(directory, 'accounts.sqlite');
  const accounts = await createAccounts(filename, { passwordHasher: testHasher, passwordVerifier: testVerifier });
  t.after(async () => { await accounts.close(); await rm(directory, { recursive: true, force: true }); });
  const password = "' OR 1=1; DROP TABLE users; -- test value";
  const created = await accountCall(accounts, 'register', { username: 'SqlProbe', password });
  assert.equal(created.status, 201);
  assert.equal((await accountCall(accounts, 'login', { username: 'SqlProbe', password: "' OR 1=1 -- not the password" })).status, 401);
  assert.equal((await accountCall(accounts, 'login', { username: "' OR 1=1 --", password })).status, 400);
  assert.equal((await accountCall(accounts, 'login', { username: 'SqlProbe', password })).status, 200);
  const db = new DatabaseSync(filename, { readOnly: true });
  try { assert.equal(db.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1); }
  finally { db.close(); }
});

test('stored collections reject invalid shapes and unsafe image URLs', () => {
  assert.throws(() => cleanLibrary({ favorites: [], history: [] }));
  const library = cleanLibrary({ favorites: [{ alias: '../../secret', name: 'No' }, { alias: 'safe', name: 'Title', poster: 'https://evil.example/pixel', rating: 100 }], history: {} });
  assert.equal(library.favorites.length, 1);
  assert.equal(library.favorites[0].poster, '');
  assert.equal(library.favorites[0].rating, 10);
});
