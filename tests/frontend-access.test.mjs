import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createFrontendAccess } from '../lib/frontend-access.mjs';
import { createAccounts, PAGES_SESSION_COOKIE, SESSION_COOKIE } from '../lib/accounts.mjs';
import { httpsOrigin } from '../lib/deployment.mjs';

const origin = 'https://yoru-anime.github.io';
const access = createFrontendAccess(origin);
function response() {
  const headers = {};
  return { headers, setHeader: (name, value) => { headers[name.toLowerCase()] = value; }, getHeader: name => headers[name.toLowerCase()] };
}
function request(headers = {}, method = 'GET', encrypted = true) {
  return { headers: { host: 'backend.example', origin, ...headers }, method, socket: { encrypted } };
}

test('Pages CORS accepts only the configured HTTPS origin and API routes', () => {
  const res = response();
  assert.equal(access.check(request(), res, '/data/catalog'), null);
  assert.equal(res.headers['access-control-allow-origin'], origin);
  assert.equal(res.headers['access-control-allow-credentials'], undefined);
  for (const foreign of ['https://evil.example', 'https://yoru-anime.github.io.evil.example', 'http://yoru-anime.github.io', 'null']) {
    const denied = response();
    assert.equal(access.check(request({ origin: foreign }), denied, '/account/me').status, 403);
    assert.equal(denied.headers['access-control-allow-origin'], undefined);
  }
  assert.equal(access.check(request(), response(), '/private/accounts.sqlite'), null);
  assert.equal(access.check(request({}, 'GET', false), response(), '/data/home').status, 403);
});

test('Pages preflight permits account CSRF and media headers without widening methods', () => {
  const res = response();
  const headers = { 'access-control-request-method': 'PUT', 'access-control-request-headers': 'Content-Type, X-Yoru-Request, X-CSRF-Token, tunnl-skip-browser-warning' };
  assert.equal(access.check(request(headers, 'OPTIONS'), res, '/account/library').status, 204);
  assert.equal(res.headers['access-control-allow-credentials'], 'true');
  assert.match(res.headers.vary, /Origin/);
  assert.equal(access.check(request({ ...headers, 'access-control-request-method': 'DELETE' }, 'OPTIONS'), response(), '/account/library').status, 403);
  assert.equal(access.check(request({ ...headers, 'access-control-request-headers': 'Authorization' }, 'OPTIONS'), response(), '/account/library').status, 403);
  assert.equal(access.check(request({ 'access-control-request-method': 'GET', 'access-control-request-headers': 'range,tunnl-skip-browser-warning' }, 'OPTIONS'), response(), '/media/signed-token').status, 204);
});

test('deployment origins reject cleartext URLs, paths and embedded credentials', () => {
  assert.equal(httpsOrigin(`${origin}/`), origin);
  for (const value of ['http://yoru-anime.github.io', `${origin}/path`, 'https://user:password@example.com', `${origin}/?x=1`, `${origin}/#x`]) assert.throws(() => httpsOrigin(value));
});

test('Pages sessions use isolated HttpOnly partitioned cookies and retain CSRF protection', async t => {
  const accounts = await createAccounts(':memory:', { frontendOrigin: origin });
  t.after(() => accounts.close());
  async function call(route, body, { cookie, csrf, headers = {}, method = body ? 'POST' : 'GET' } = {}) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(req, request({ 'content-type': 'application/json', 'x-yoru-request': '1', 'sec-fetch-site': 'cross-site', ...headers }, method));
    if (cookie) req.headers.cookie = cookie.split(';')[0];
    if (csrf) req.headers['x-csrf-token'] = csrf;
    const res = response();
    let result;
    try { await accounts.handle(req, res, `/account/${route}`, (_, status, data) => { result = { status, data, headers: res.headers }; }); }
    catch (error) { result = { status: error.status, data: { error: error.message } }; }
    return result;
  }
  const credentials = { username: 'PagesUser', password: 'Long pages test password 2026' };
  assert.equal((await call('register', credentials, { headers: { origin: 'https://evil.example' } })).status, 403);
  const registered = await call('register', credentials);
  assert.equal(registered.status, 201);
  const cookie = registered.headers['set-cookie'];
  assert.match(cookie, new RegExp(`^${PAGES_SESSION_COOKIE}=[a-f0-9]{64}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned;`));
  assert.equal(registered.data.token, undefined);
  assert.equal((await call('me', null, { cookie })).data.user.username, credentials.username);
  assert.equal((await call('me', null, { cookie, headers: { origin: 'https://backend.example', 'sec-fetch-site': 'same-origin' } })).data.user, null);
  const library = { favorites: [{ alias: 'test-anime', name: 'Title' }], history: {} };
  assert.equal((await call('library', { library, revision: 0 }, { cookie, method: 'PUT' })).status, 403);
  const saved = await call('library', { library, revision: 0 }, { cookie, csrf: registered.data.csrf, method: 'PUT' });
  assert.equal(saved.status, 200);
  assert.equal((await call('me', null, { cookie })).data.library.favorites.length, 1);
  const local = await call('login', credentials, { headers: { origin: 'https://backend.example', 'sec-fetch-site': 'same-origin' } });
  assert.match(local.headers['set-cookie'], new RegExp(`^${SESSION_COOKIE}=.*SameSite=Strict`));
  assert.equal(local.data.user.id, registered.data.user.id);
  const logout = await call('logout', {}, { cookie, csrf: registered.data.csrf });
  assert.match(logout.headers['set-cookie'], /SameSite=None; Partitioned; Max-Age=0/);
  assert.equal((await call('me', null, { cookie })).data.user, null);
  assert.equal((await call('me', null, { cookie: local.headers['set-cookie'], headers: { origin: 'https://backend.example', 'sec-fetch-site': 'same-origin' } })).data.user.username, credentials.username);
});
