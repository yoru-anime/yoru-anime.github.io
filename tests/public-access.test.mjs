import test from 'node:test';
import assert from 'node:assert/strict';
import { publicURL, isTunnelRequest, clientAddress } from '../lib/public-access.mjs';

const url = 'https://yoru-test-bright-moon.run.pinggy-free.link';
const state = { url, originPort: 4174 };
const request = () => ({ headers: { host: new URL(url).host, 'cf-connecting-ip': '203.0.113.42' }, socket: { encrypted: true, remoteAddress: '127.0.0.1', localPort: 4174 } });

test('public access accepts an exact HTTPS Pinggy tunnel origin', () => {
  assert.equal(publicURL(url), url);
  assert.equal(publicURL('https://yoru-test.run.pinggy-free.link'), 'https://yoru-test.run.pinggy-free.link');
  assert.equal(publicURL('https://yoru-test.a.free.pinggy.link'), 'https://yoru-test.a.free.pinggy.link');
  for (const value of ['http://yoru.run.pinggy-free.link', `${url}:444`, `${url}/path`, `${url}?x=1`, `${url}#x`, 'https://run.pinggy-free.link.evil.example', 'https://user:pass@yoru.run.pinggy-free.link', 'https://evil.example']) assert.equal(publicURL(value), null);
});

test('public access accepts fxTunnel subdomains without broadening trust to other hosts', () => {
  assert.equal(publicURL('https://yoru-home.fxtun.ru'), 'https://yoru-home.fxtun.ru');
  assert.equal(publicURL('https://a.fxtun.ru'), 'https://a.fxtun.ru');
  for (const value of ['http://yoru.fxtun.ru', 'https://fxtun.ru', 'https://yoru.fxtun.ru.evil.example', 'https://x.yoru.fxtun.ru', 'https://-yoru.fxtun.ru', 'https://yoru-.fxtun.ru', `https://${'a'.repeat(33)}.fxtun.ru`, 'https://yoru.fxtun.ru:444', 'https://yoru.fxtun.ru/path']) assert.equal(publicURL(value), null);
  const active = { url: 'https://yoru-home.fxtun.ru', originPort: 4174 };
  const req = request();
  req.headers.host = 'yoru-home.fxtun.ru';
  assert.equal(isTunnelRequest(req, active), true);
  req.socket.remoteAddress = '26.1.2.3';
  assert.equal(isTunnelRequest(req, active), false);
});

test('only encrypted loopback requests for the active tunnel host and port are trusted', () => {
  assert.equal(isTunnelRequest(request(), state), true);
  assert.equal(isTunnelRequest(request(), null), false);
  for (const changed of [
    { headers: { host: 'other.run.pinggy-free.link' } },
    { socket: { encrypted: false } },
    { socket: { remoteAddress: '26.1.2.3' } },
    { socket: { localPort: 4184 } },
  ]) {
    const req = request();
    Object.assign(req.headers, changed.headers);
    Object.assign(req.socket, changed.socket);
    assert.equal(isTunnelRequest(req, state), false);
  }
});

test('tunnl.gg accepts only a single HTTPS subdomain and the active loopback connection', () => {
  const url = 'https://bright-eagle-78477b03.tunnl.gg';
  assert.equal(publicURL(url), url);
  for (const value of ['http://bright-eagle.tunnl.gg', 'https://tunnl.gg', 'https://bright.tunnl.gg.evil.example', 'https://x.bright.tunnl.gg', 'https://-bright.tunnl.gg', 'https://bright-.tunnl.gg', `https://${'a'.repeat(64)}.tunnl.gg`, `${url}/private`, `${url}?x=1`, 'https://user:pass@bright.tunnl.gg', 'https://bright.tunnl.gg:443']) {
    // The URL parser normalizes an explicit default HTTPS port.
    assert.equal(publicURL(value), value.endsWith(':443') ? 'https://bright.tunnl.gg' : null);
  }
  const active = { url, provider: 'tunnl', originPort: 4174 };
  const req = request();
  req.headers.host = new URL(url).host;
  assert.equal(isTunnelRequest(req, active), true);
  req.socket.remoteAddress = '26.1.2.3';
  assert.equal(isTunnelRequest(req, active), false);
  req.socket.remoteAddress = '127.0.0.1';
  req.headers.host = 'old-tunnel.tunnl.gg';
  assert.equal(isTunnelRequest(req, active), false);
});

test('client rate limits ignore forwarded addresses outside the trusted tunnel', () => {
  const req = request();
  assert.equal(clientAddress(req), '127.0.0.1');
  req.publicTunnel = isTunnelRequest(req, state);
  assert.equal(clientAddress(req), '203.0.113.42');
  req.headers['cf-connecting-ip'] = '2001:db8::1';
  assert.equal(clientAddress(req), '2001:db8::1');
  req.headers['cf-connecting-ip'] = '203.0.113.42, 1.1.1.1';
  assert.equal(clientAddress(req), '127.0.0.1');
  req.tunnelProvider = 'pinggy';
  req.headers['x-forwarded-for'] = '1.1.1.1, 203.0.113.24';
  assert.equal(clientAddress(req), '203.0.113.24');
  req.tunnelProvider = 'fxtunnel';
  req.headers['cf-connecting-ip'] = '203.0.113.42';
  assert.equal(clientAddress(req), '127.0.0.1');
  req.tunnelProvider = 'tunnl';
  assert.equal(clientAddress(req), '127.0.0.1');
  req.publicTunnel = false;
  assert.equal(clientAddress(req), '127.0.0.1');
});
