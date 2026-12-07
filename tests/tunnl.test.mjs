import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { TUNNL_HOST_KEY, TUNNL_HOST_FINGERPRINT, tunnlSshArgs } from '../lib/tunnl.mjs';
import { createHttpTunnelBridge } from '../lib/http-tunnel-bridge.mjs';
import https from 'node:https';
import http from 'node:http';
import selfsigned from 'selfsigned';

const listen = server => new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });

test('tunnl.gg pins its published SSH key and uses anonymous forwarding without the inspector', () => {
  const fingerprint = `SHA256:${createHash('sha256').update(Buffer.from(TUNNL_HOST_KEY.split(' ')[2], 'base64')).digest('base64').replace(/=+$/, '')}`;
  assert.equal(fingerprint, TUNNL_HOST_FINGERPRINT);
  const args = tunnlSshArgs({ identity: 'C:\\Yoru folder\\key', knownHosts: 'C:\\Yoru folder\\known_hosts', bridgePort: 45678 });
  assert.ok(args.includes('StrictHostKeyChecking=yes'));
  assert.ok(args.includes('UserKnownHostsFile=C:\\Yoru folder\\known_hosts'));
  assert.equal(args[args.indexOf('-R') + 1], '80:127.0.0.1:45678');
  assert.equal(args[args.indexOf('-i') + 1], 'C:\\Yoru folder\\key');
  assert.ok(args.includes('yoru@proxy.tunnl.gg'));
  assert.ok(!args.some(value => value.includes('pro@') || value.includes('stable@')));
  assert.equal(args.at(-1), 'output=json');
  assert.throws(() => tunnlSshArgs({ bridgePort: 0 }));
});

test('tunnl.gg bridge verifies the active host, preserves account origins and streams media over trusted HTTPS', async () => {
  const tls = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], { keySize: 2048, extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }] });
  const received = [];
  const origin = https.createServer({ key: tls.private, cert: tls.cert }, (req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      received.push({ encrypted: req.socket.encrypted, url: req.url, headers: req.headers, body });
      res.writeHead(206, { 'Content-Type': 'video/mp2t', 'Content-Range': 'bytes 0-5/6', 'Set-Cookie': '__Host-yoru_session=test; Path=/; Secure; HttpOnly; SameSite=Strict' });
      res.write('abc');
      setImmediate(() => res.end('def'));
    });
  });
  const originPort = await listen(origin);
  let state;
  const bridge = createHttpTunnelBridge({ provider: 'tunnl', originPort, ca: tls.cert, getState: async () => state });
  const bridgePort = await listen(bridge);
  const active = { provider: 'tunnl', pid: process.pid, url: 'https://yoru-test.tunnl.gg', originPort, bridgePort };
  const request = (port, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/media/sample?x=1', method: 'POST', headers: { Host: 'yoru-test.tunnl.gg', Origin: 'https://yoru-test.tunnl.gg', Cookie: '__Host-yoru_session=test', Range: 'bytes=0-5', ...headers } }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end('account-body');
  });
  try {
    assert.equal((await request(bridgePort)).status, 421);
    for (const changed of [{ provider: 'fxtunnel' }, { pid: process.pid + 1 }, { bridgePort: bridgePort + 1 }, { originPort: originPort + 1 }]) {
      state = { ...active, ...changed };
      assert.equal((await request(bridgePort)).status, 421);
    }
    state = active;
    assert.equal((await request(bridgePort, { Host: 'evil.example', 'X-Forwarded-Host': 'yoru-test.tunnl.gg' })).status, 421);
    assert.equal(received.length, 0);
    const response = await request(bridgePort);
    assert.equal(response.status, 206);
    assert.equal(response.body, 'abcdef');
    assert.equal(response.headers['content-range'], 'bytes 0-5/6');
    assert.match(response.headers['set-cookie'][0], /Secure; HttpOnly; SameSite=Strict/);
    assert.equal(received[0].encrypted, true);
    assert.equal(received[0].headers.host, 'yoru-test.tunnl.gg');
    assert.equal(received[0].headers.origin, 'https://yoru-test.tunnl.gg');
    assert.equal(received[0].headers.cookie, '__Host-yoru_session=test');
    assert.equal(received[0].headers.range, 'bytes=0-5');
    assert.equal(received[0].url, '/media/sample?x=1');
    assert.equal(received[0].body, 'account-body');
    const untrusted = createHttpTunnelBridge({ provider: 'tunnl', originPort, ca: 'untrusted', getState: async () => state });
    const otherPort = await listen(untrusted);
    try {
      state = { ...active, bridgePort: otherPort };
      assert.equal((await request(otherPort)).status, 502);
      assert.equal(received.length, 1);
    } finally { await close(untrusted); }
  } finally { await close(bridge); await close(origin); }
});
