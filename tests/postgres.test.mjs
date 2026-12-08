import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createHash, randomBytes } from 'node:crypto';
import { createAccounts } from '../lib/accounts.mjs';
import { createAccountDatabase } from '../lib/account-database.mjs';

const databaseUrl = process.env.YORU_TEST_POSTGRES_URL;
test('PostgreSQL preserves secure accounts across instances and prevents concurrent collection overwrites', { skip: !databaseUrl }, async t => {
  const db = await createAccountDatabase(null, { databaseUrl, initialize: false });
  const testHasher = async value => `test-hash$${createHash('sha256').update(value).digest('hex')}`;
  let pausedLogin = false, loginVerifiedResolve, releaseLoginResolve;
  let loginVerified = Promise.resolve(), loginRelease = Promise.resolve();
  let pausedHashes = new Set(), hashCount = 0, bothHashesResolve, releaseHashesResolve;
  let bothHashes = Promise.resolve(), hashesRelease = Promise.resolve();
  const testVerifier = async (value, encoded) => {
    const valid = encoded === await testHasher(value);
    if (pausedLogin && value === 'Old password for PostgreSQL login race') {
      pausedLogin = false;
      loginVerifiedResolve();
      await loginRelease;
    }
    return valid;
  };
  const gatedHasher = async value => {
    if (pausedHashes.has(value)) {
      hashCount++;
      if (hashCount === 2) bothHashesResolve();
      await hashesRelease;
    }
    return testHasher(value);
  };
  const accountOptions = { databaseUrl, initializeDatabase: false, frontendOrigin: 'https://yoru-anime.github.io', passwordHasher: gatedHasher, passwordVerifier: testVerifier };
  const first = await createAccounts(null, accountOptions);
  const second = await createAccounts(null, accountOptions);
  const username = `pg_${randomBytes(6).toString('hex')}`;
  const password = randomBytes(24).toString('hex');
  const testAddress = `198.18.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
  let userId;
  const extraUserIds = [];
  t.after(async () => {
    if (userId) await db.query('DELETE FROM users WHERE id=$1 AND username=$2', userId, username);
    for (const id of extraUserIds) await db.query('DELETE FROM users WHERE id=$1', id);
    await Promise.all([first.close(), second.close(), db.close()]);
  });
  const call = async (accounts, route, body, options = {}) => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = options.method || (body ? 'POST' : 'GET');
    req.socket = { encrypted: true, remoteAddress: testAddress };
    req.headers = { host: 'yoru-api.vercel.app', origin: 'https://yoru-anime.github.io', 'content-type': 'application/json', 'x-yoru-request': '1', cookie: options.cookie?.split(';')[0], 'x-csrf-token': options.csrf, ...options.headers };
    const headers = {};
    let result;
    try { await accounts.handle(req, { setHeader: (key, value) => { headers[key] = value; } }, `/account/${route}`, (_, status, data) => { result = { status, data, headers }; }); }
    catch (error) { result = { status: error.status || 500, data: { error: error.stack }, headers }; }
    return result;
  };
  const registration = await call(first, 'register', { username, password });
  assert.equal(registration.status, 201, registration.data.error);
  userId = registration.data.user.id;
  assert.equal(typeof registration.data.user.createdAt, 'number');
  const cookie = registration.headers['Set-Cookie'];
  const csrf = registration.data.csrf;
  assert.match(cookie, /HttpOnly; Secure; SameSite=None; Partitioned/);
  assert.equal((await call(second, 'me', null, { cookie })).data.user.id, userId);
  const library = name => ({ favorites: [{ alias: name, name }], history: {} });
  assert.equal((await call(second, 'library', { revision: 0, library: library('no-csrf') }, { method: 'PUT', cookie })).status, 403);
  const writes = await Promise.all([first, second].map((accounts, index) => call(accounts, 'library', { revision: 0, library: library(`choice-${index}`) }, { method: 'PUT', cookie, csrf })));
  assert.deepEqual(writes.map(result => result.status).sort(), [200, 409]);
  const saved = await call(second, 'me', null, { cookie });
  assert.equal(saved.data.revision, 1);
  assert.equal(saved.data.library.favorites.length, 1);
  const reloaded = await createAccounts(null, accountOptions);
  try { assert.deepEqual((await call(reloaded, 'me', null, { cookie })).data.library, saved.data.library); }
  finally { await reloaded.close(); }
  const otherLogin = await call(second, 'login', { username, password });
  assert.equal(otherLogin.status, 200);
  const changed = await call(first, 'password', { oldPassword: password, password: `${password}new` }, { cookie, csrf });
  assert.equal(changed.status, 200, changed.data.error);
  assert.equal((await call(second, 'me', null, { cookie: otherLogin.headers['Set-Cookie'] })).data.user, null);
  assert.equal((await call(second, 'login', { username, password })).status, 401);

  const loginRaceUsername = `pg_login_${randomBytes(5).toString('hex')}`;
  const loginRacePassword = 'Old password for PostgreSQL login race';
  const loginRaceRegistration = await call(first, 'register', { username: loginRaceUsername, password: loginRacePassword });
  assert.equal(loginRaceRegistration.status, 201, loginRaceRegistration.data.error);
  extraUserIds.push(loginRaceRegistration.data.user.id);
  loginVerified = new Promise(resolve => { loginVerifiedResolve = resolve; });
  loginRelease = new Promise(resolve => { releaseLoginResolve = resolve; });
  pausedLogin = true;
  const staleLogin = call(first, 'login', { username: loginRaceUsername, password: loginRacePassword });
  await loginVerified;
  const concurrentChange = await call(second, 'password', { oldPassword: loginRacePassword, password: 'New password after PostgreSQL race' }, { cookie: loginRaceRegistration.headers['Set-Cookie'], csrf: loginRaceRegistration.data.csrf });
  assert.equal(concurrentChange.status, 200, concurrentChange.data.error);
  releaseLoginResolve();
  const staleLoginResult = await staleLogin;
  assert.equal(staleLoginResult.status, 401);
  assert.equal(staleLoginResult.headers['Set-Cookie'], undefined);
  assert.equal((await call(second, 'me', null, { cookie: concurrentChange.headers['Set-Cookie'] })).data.user.username, loginRaceUsername);

  const changeRaceUsername = `pg_change_${randomBytes(5).toString('hex')}`;
  const changeRacePassword = 'Original password for PostgreSQL race';
  const changeRaceRegistration = await call(first, 'register', { username: changeRaceUsername, password: changeRacePassword });
  assert.equal(changeRaceRegistration.status, 201, changeRaceRegistration.data.error);
  extraUserIds.push(changeRaceRegistration.data.user.id);
  pausedHashes = new Set(['New PostgreSQL option A', 'New PostgreSQL option B']);
  hashCount = 0;
  bothHashes = new Promise(resolve => { bothHashesResolve = resolve; });
  hashesRelease = new Promise(resolve => { releaseHashesResolve = resolve; });
  const changeOptions = { cookie: changeRaceRegistration.headers['Set-Cookie'], csrf: changeRaceRegistration.data.csrf };
  const changeA = call(first, 'password', { oldPassword: changeRacePassword, password: 'New PostgreSQL option A' }, changeOptions);
  const changeB = call(second, 'password', { oldPassword: changeRacePassword, password: 'New PostgreSQL option B' }, changeOptions);
  await bothHashes;
  releaseHashesResolve();
  const changeResults = await Promise.all([changeA, changeB]);
  assert.deepEqual(changeResults.map(result => result.status).sort(), [200, 401]);
  const winningChange = changeResults.find(result => result.status === 200);
  assert.equal((await call(first, 'me', null, { cookie: changeRaceRegistration.headers['Set-Cookie'] })).data.user, null);
  assert.equal((await call(first, 'me', null, { cookie: winningChange.headers['Set-Cookie'] })).data.user.username, changeRaceUsername);

  const [permissions] = await db.query("SELECT has_schema_privilege('anon', 'yoru', 'USAGE') AS anon, has_schema_privilege('authenticated', 'yoru', 'USAGE') AS authenticated");
  assert.equal(permissions.anon, false);
  assert.equal(permissions.authenticated, false);
});
