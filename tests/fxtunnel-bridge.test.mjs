import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import selfsigned from 'selfsigned';
import { createFxTunnelBridge } from '../lib/fxtunnel-bridge.mjs';

const listen = server => new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
function request(port, options = {}, body = '') {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: '/media/test?x=1', method: 'POST', headers: { Host: 'yoru-test.fxtun.ru', Origin: 'https://yoru-test.fxtun.ru', Cookie: '__Host-yoru_session=test', Range: 'bytes=2-4', ...options.headers } }, res => {
      let text = '';
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('fxTunnel bridge preserves HTTPS, account headers and partial media responses', async () => {
  const tls = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], { keySize: 2048, extensions: [{ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }] });
  const received = [];
  const origin = https.createServer({ key: tls.private, cert: tls.cert }, (req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      received.push({ encrypted: req.socket.encrypted, url: req.url, method: req.method, headers: req.headers, body });
      res.writeHead(206, { 'Content-Type': 'video/mp2t', 'Content-Range': 'bytes 2-4/10', 'Set-Cookie': '__Host-yoru_session=test; Path=/; Secure; HttpOnly; SameSite=Strict' });
      res.end('abc');
    });
  });
  const originPort = await listen(origin);
  let state;
  const bridge = createFxTunnelBridge({ originPort, ca: tls.cert, getState: async () => state });
  const bridgePort = await listen(bridge);
  const active = { provider: 'fxtunnel', pid: process.pid, url: 'https://yoru-test.fxtun.ru', originPort, bridgePort };
  try {
    assert.equal((await request(bridgePort)).status, 421);
    state = { ...active };
    for (const changed of [{ pid: process.pid + 1 }, { provider: 'pinggy' }, { originPort: originPort + 1 }, { bridgePort: bridgePort + 1 }]) {
      state = { ...active, ...changed };
      assert.equal((await request(bridgePort)).status, 421);
    }
    state = active;
    assert.equal((await request(bridgePort, { headers: { Host: 'evil.example', 'X-Forwarded-Host': 'yoru-test.fxtun.ru' } })).status, 421);
    assert.equal(received.length, 0);
    const response = await request(bridgePort, {}, 'account-test');
    assert.equal(response.status, 206);
    assert.equal(response.body, 'abc');
    assert.equal(response.headers['content-range'], 'bytes 2-4/10');
    assert.match(response.headers['set-cookie'][0], /Secure; HttpOnly; SameSite=Strict/);
    assert.equal(received.length, 1);
    const incoming = received[0];
    assert.equal(incoming.encrypted, true);
    assert.equal(incoming.url, '/media/test?x=1');
    assert.equal(incoming.method, 'POST');
    assert.equal(incoming.body, 'account-test');
    assert.equal(incoming.headers.host, 'yoru-test.fxtun.ru');
    assert.equal(incoming.headers.origin, 'https://yoru-test.fxtun.ru');
    assert.equal(incoming.headers.cookie, '__Host-yoru_session=test');
    assert.equal(incoming.headers.range, 'bytes=2-4');
    const untrusted = createFxTunnelBridge({ originPort, ca: 'not a trusted certificate', getState: async () => state });
    const untrustedPort = await listen(untrusted);
    try {
      state = { ...active, bridgePort: untrustedPort };
      assert.equal((await request(untrustedPort)).status, 502);
      assert.equal(received.length, 1);
    } finally { await close(untrusted); }
  } finally { await close(bridge); await close(origin); }
});
