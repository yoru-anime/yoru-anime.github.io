import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { createAccounts } from '../lib/accounts.mjs';
import { createAccountDatabase } from '../lib/account-database.mjs';

const databaseUrl = process.env.YORU_TEST_POSTGRES_URL;
test('PostgreSQL preserves secure accounts across instances and prevents concurrent collection overwrites', { skip: !databaseUrl }, async t => {
  const db = await createAccountDatabase(null, { databaseUrl, initialize: false });
  const first = await createAccounts(null, { databaseUrl, initializeDatabase: false, frontendOrigin: 'https://yoru-anime.github.io' });
  const second = await createAccounts(null, { databaseUrl, initializeDatabase: false, frontendOrigin: 'https://yoru-anime.github.io' });
  const username = `pg_${randomBytes(6).toString('hex')}`;
  const password = randomBytes(24).toString('hex');
  const testAddress = `198.18.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
  let userId;
  t.after(async () => {
    if (userId) await db.query('DELETE FROM users WHERE id=$1 AND username=$2', userId, username);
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
  const reloaded = await createAccounts(null, { databaseUrl, initializeDatabase: false, frontendOrigin: 'https://yoru-anime.github.io' });
  try { assert.deepEqual((await call(reloaded, 'me', null, { cookie })).data.library, saved.data.library); }
  finally { await reloaded.close(); }
  const otherLogin = await call(second, 'login', { username, password });
  assert.equal(otherLogin.status, 200);
  const changed = await call(first, 'password', { oldPassword: password, password: `${password}new` }, { cookie, csrf });
  assert.equal(changed.status, 200, changed.data.error);
  assert.equal((await call(second, 'me', null, { cookie: otherLogin.headers['Set-Cookie'] })).data.user, null);
  assert.equal((await call(second, 'login', { username, password })).status, 401);
  const [permissions] = await db.query("SELECT has_schema_privilege('anon', 'yoru', 'USAGE') AS anon, has_schema_privilege('authenticated', 'yoru', 'USAGE') AS authenticated");
  assert.equal(permissions.anon, false);
  assert.equal(permissions.authenticated, false);
});
