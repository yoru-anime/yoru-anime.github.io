import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHostedAccess, isSecureRequest } from '../lib/hosting.mjs';
import { buildHosting } from '../lib/hosting-build.mjs';
import { clientAddress } from '../lib/public-access.mjs';
import { ROOT } from '../lib/source.mjs';
import { createVoiceContext } from '../lib/voice-context.mjs';
import { createMediaRelay } from '../lib/media.mjs';

const publicOrigin = 'https://yoru-test.alwaysdata.net';
const frontend = 'https://yoru-anime.github.io';

test('hosting trusts HTTPS metadata only from an exact configured proxy and public host', () => {
  assert.equal(createHostedAccess({}), null);
  for (const invalid of [{ YORU_PUBLIC_ORIGIN: 'http://example.com' }, { YORU_PROXY_ADDRESSES: '*' }, { YORU_PROXY_ADDRESSES: '10.0.0.0/8' }, { HOST: 'example.com' }, { PORT: '-1' }]) {
    assert.throws(() => createHostedAccess({ YORU_PUBLIC_ORIGIN: publicOrigin, ...invalid }));
  }
  const hosting = createHostedAccess({ YORU_PUBLIC_ORIGIN: publicOrigin, IP: '127.0.0.1', PORT: '8080' });
  const request = (remoteAddress = '::ffff:127.0.0.1', headers = {}) => ({ headers: { host: new URL(publicOrigin).host, 'x-forwarded-proto': 'https', 'x-real-ip': '203.0.113.42', ...headers }, socket: { remoteAddress } });
  const remote = request('203.0.113.1');
  assert.equal(hosting.check(remote).status, 403);
  assert.equal(isSecureRequest(remote), false);
  for (const value of ['http', 'https,http', 'https, https', undefined]) {
    const req = request('127.0.0.1', { 'x-forwarded-proto': value });
    assert.equal(hosting.check(req).status, 426);
    assert.equal(isSecureRequest(req), false);
  }
  assert.equal(hosting.check(request('127.0.0.1', { host: 'evil.example', 'x-forwarded-host': new URL(publicOrigin).host })).status, 421);
  const valid = request();
  assert.equal(hosting.check(valid), null);
  assert.equal(isSecureRequest(valid), true);
  assert.equal(clientAddress(valid), '203.0.113.42');
});

test('hosted accounts, CORS and private files stay protected, and data survives a process restart and backup', { timeout: 45000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'yoru-hosting-test-'));
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const env = { ...process.env, HOST: '127.0.0.1', PORT: String(port), YORU_PUBLIC_ORIGIN: publicOrigin, YORU_FRONTEND_ORIGIN: frontend, YORU_DATA_DIR: directory, YORU_PROXY_ADDRESSES: '127.0.0.1,::1', YORU_MEDIA_SECRET: 'ab'.repeat(32) };
  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  }
  t.after(async () => { await stop(); await rm(directory, { recursive: true, force: true }); });
  async function start() {
    child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error(`Hosted server startup timed out: ${output}`)), 15000);
      const fail = error => { clearTimeout(timer); reject(error); };
      child.once('error', fail);
      child.once('exit', code => fail(new Error(`Hosted server exited ${code}: ${output}`)));
      child.stderr.on('data', bytes => { output += String(bytes); });
      child.stdout.on('data', bytes => {
        output += String(bytes);
        if (output.includes(`http://127.0.0.1:${port}`)) { clearTimeout(timer); resolve(); }
      });
    });
  }
  async function call(route, { body, headers = {}, method = body ? 'POST' : 'GET' } = {}) {
    return new Promise((resolve, reject) => {
      const outgoing = request(`http://127.0.0.1:${port}${route}`, {
        method,
        headers: { host: new URL(publicOrigin).host, origin: frontend, 'x-forwarded-proto': 'https', 'x-real-ip': '203.0.113.42', 'x-yoru-request': '1', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        signal: AbortSignal.timeout(10000),
      }, incoming => {
        const chunks = [];
        incoming.on('data', chunk => chunks.push(chunk));
        incoming.on('error', reject);
        incoming.on('end', () => resolve({ status: incoming.statusCode, headers: { get: name => incoming.headers[name]?.toString() || null }, json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      });
      outgoing.on('error', reject);
      outgoing.end(body ? JSON.stringify(body) : undefined);
    });
  }
  await start();
  assert.equal((await call('/account/me', { headers: { 'x-forwarded-proto': 'http' } })).status, 426);
  assert.equal((await call('/health', { headers: { host: 'evil.example' } })).status, 421);
  const health = await call('/health');
  assert.equal(health.headers.get('access-control-allow-origin'), frontend);
  assert.equal((await health.json()).localUrl, undefined);
  const preflight = await call('/account/library', { method: 'OPTIONS', headers: { 'access-control-request-method': 'PUT', 'access-control-request-headers': 'content-type,x-yoru-request,x-csrf-token' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-credentials'), 'true');
  assert.equal((await call('/data/home', { headers: { origin: 'https://evil.example' } })).status, 403);
  for (const route of ['/private/accounts.sqlite', '/.env', '/deploy.config.json']) assert.equal((await call(route, { headers: { origin: publicOrigin } })).status, 404);
  assert.equal((await call('/data/voices/not-a-real-alias/studioband/1')).status, 410);
  assert.equal((await call('/data/voices/not-a-real-alias?provider=studioband')).status, 410);
  assert.equal((await call('/data/voices/not-a-real-alias?provider=unknown')).status, 400);
  assert.equal((await call('/data/catalog-voices?provider=unknown&alias=valid')).status, 400);
  assert.equal((await call('/data/catalog-voices?provider=dreamcast&alias=../private')).status, 400);
  assert.equal((await call('/data/catalog-voices?provider=dreamcast&alias=valid', { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('/data/catalog-voices?provider=dreamcast&alias=valid', { method: 'POST' })).status, 405);
  const context = createVoiceContext(Buffer.from(env.YORU_MEDIA_SECRET, 'hex')).issue({ alias: 'not-a-real-alias', restriction: true }).voiceContext;
  assert.equal((await call(`/data/voices/not-a-real-alias/dreamcast/1?context=${context}`)).status, 403, 'Signed restrictions must apply without fetching AniLibria');
  assert.equal((await call(`/data/voices/another-alias/dreamcast/1?context=${context}`)).status, 400);
  const protectedMedia = createMediaRelay(Buffer.from(env.YORU_MEDIA_SECRET, 'hex')).wrap('https://play.dreamerscast.com/hls/fixture/chunk.m3u8', { adult: true });
  assert.equal((await call(protectedMedia)).status, 403);
  assert.equal((await (await call(protectedMedia)).json()).code, 'AGE_REQUIRED');
  assert.equal((await call('/account/age-confirm', { body: { birthDate: '2020-01-01', confirmed: true } })).status, 403);
  assert.equal((await call('/account/age-confirm', { body: { birthDate: '1990-01-01', confirmed: true }, headers: { origin: 'https://evil.example' } })).status, 403);
  const ageConfirmed = await call('/account/age-confirm', { body: { birthDate: '1990-01-01', confirmed: true } });
  assert.equal(ageConfirmed.status, 200);
  const { token } = await ageConfirmed.json();
  assert.ok(token);
  const protectedContext = createVoiceContext(Buffer.from(env.YORU_MEDIA_SECRET, 'hex')).issue({ alias: 'protected-release', provider: 'anilibria', age: '18+' }).voiceContext;
  assert.equal((await call(`/data/voices/protected-release/anilibria/1?context=${protectedContext}`)).status, 403);
  assert.equal((await call('/internal/analysis/claim', { body: {} })).status, 403);
  const dataAddress = '198.51.100.80';
  let generalResponse;
  for (let index = 0; index < 121; index++) generalResponse = await call('/data/home', { headers: { 'x-real-ip': dataAddress } });
  assert.equal(generalResponse.status, 429);
  assert.ok(Number(generalResponse.headers.get('retry-after')) >= 1 && Number(generalResponse.headers.get('retry-after')) <= 60);
  const voicesAddress = '198.51.100.81';
  let voicesResponse;
  for (let index = 0; index < 31; index++) voicesResponse = await call('/data/voices/not-a-real-alias/dreamcast/not-an-episode', { headers: { 'x-real-ip': voicesAddress } });
  assert.equal(voicesResponse.status, 429);
  assert.ok(Number(voicesResponse.headers.get('retry-after')) >= 1 && Number(voicesResponse.headers.get('retry-after')) <= 60);
  const catalogAddress = '198.51.100.82';
  let catalogResponse;
  for (let index = 0; index < 31; index++) catalogResponse = await call('/data/catalog-voices?provider=unknown&alias=valid', { headers: { 'x-real-ip': catalogAddress } });
  assert.equal(catalogResponse.status, 429);
  assert.ok(Number(catalogResponse.headers.get('retry-after')) >= 1 && Number(catalogResponse.headers.get('retry-after')) <= 60);
  assert.equal((await call('/data/voices/not-a-real-alias?provider=unknown', { headers: { 'x-real-ip': catalogAddress } })).status, 400, 'Background catalog checks must not consume the playback discovery budget');
  const credentials = { username: 'HostedUser', password: 'Hosted test password 2026' };
  const registered = await call('/account/register', { body: credentials });
  assert.equal(registered.status, 201);
  const user = await registered.json();
  const cookie = registered.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; Secure; SameSite=None; Partitioned/);
  const library = { favorites: [{ alias: 'saved-anime', name: 'Сохранённое аниме' }], history: {} };
  assert.equal((await call('/account/library', { method: 'PUT', body: { library, revision: 0 }, headers: { cookie } })).status, 403);
  assert.equal((await call('/account/library', { method: 'PUT', body: { library, revision: 0 }, headers: { cookie, 'x-csrf-token': user.csrf } })).status, 200);
  const backup = path.join(directory, 'migration', 'accounts.sqlite');
  execFileSync(process.execPath, ['scripts/backup-accounts.mjs', backup], { cwd: ROOT, env, stdio: 'pipe' });
  assert.throws(() => execFileSync(process.execPath, ['scripts/backup-accounts.mjs', backup], { cwd: ROOT, env, stdio: 'pipe' }));
  const copied = new DatabaseSync(backup, { readOnly: true });
  try {
    assert.equal(copied.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1);
    assert.match(copied.prepare('SELECT data FROM libraries').get().data, /saved-anime/);
  } finally { copied.close(); }
  await stop();
  await start();
  const me = await (await call('/account/me', { headers: { cookie } })).json();
  assert.equal(me.user.id, user.user.id);
  assert.equal(me.library.favorites[0].alias, 'saved-anime');
  const login = await call('/account/login', { body: credentials });
  assert.equal(login.status, 200);
  assert.equal((await login.json()).user.id, user.user.id);
});

test('the hosting upload artifact excludes live accounts, certificates, environment and logs', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'yoru-hosting-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const build = await buildHosting({ parentDirectory: directory, sourceCommit: 'test' });
  const entries = await readdir(build.outputDirectory, { recursive: true });
  assert.ok(entries.includes('server.mjs') && entries.includes('package-lock.json'));
  assert.equal(entries.some(entry => /(^|[\\/])(?:private|node_modules|verification|\.git|\.cache)(?:[\\/]|$)|\.sqlite(?:-|$)|\.pem$|\.log$|(^|[\\/])\.env$/.test(entry)), false);
  assert.equal(JSON.parse(await readFile(path.join(build.outputDirectory, 'hosting-build.json'), 'utf8')).accountDatabaseIncluded, false);
  assert.match(await readFile(path.join(build.outputDirectory, 'deploy', 'Dockerfile'), 'utf8'), /npm ci --omit=dev/);
});
