import http from 'node:http';
import https from 'node:https';
import { tunnelState } from './public-access.mjs';

function endToEndHeaders(headers) {
  const connection = String(headers.connection || '').split(',').map(value => value.trim().toLowerCase());
  const blocked = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', ...connection]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !blocked.has(name.toLowerCase())));
}

// HTTP-only tunnel clients reach an isolated loopback listener. The application
// still receives HTTPS with its verified certificate and the active public Host.
export function createHttpTunnelBridge({ originPort, ca, provider = 'fxtunnel', getState = tunnelState, ownerPid = process.pid }) {
  if (!['fxtunnel', 'tunnl'].includes(provider)) throw new Error('Unsupported HTTP tunnel bridge');
  const agent = new https.Agent({ keepAlive: true, ca, servername: 'localhost' });
  const server = http.createServer(async (req, res) => {
    let upstream;
    const fail = status => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.destroy();
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: status === 421 ? 'Недопустимый адрес туннеля.' : 'Локальный сервер YORU недоступен.' }));
    };
    try {
      const state = await getState();
      const address = server.address();
      if (!state || state.provider !== provider || state.pid !== ownerPid
        || state.originPort !== originPort || state.bridgePort !== address?.port
        || req.socket.remoteAddress !== '127.0.0.1'
        || req.headers.host !== new URL(state.url).host || !req.url.startsWith('/')) return fail(421);
      const headers = endToEndHeaders(req.headers);
      headers.host = new URL(state.url).host;
      upstream = https.request({ hostname: '127.0.0.1', port: originPort, servername: 'localhost', agent, method: req.method, path: req.url, headers }, response => {
        res.writeHead(response.statusCode, endToEndHeaders(response.headers));
        response.on('error', () => res.destroy());
        response.pipe(res);
      });
      upstream.setTimeout(45_000, () => upstream.destroy(new Error('Local HTTPS timeout')));
      upstream.on('error', () => fail(502));
      req.on('aborted', () => upstream.destroy());
      req.on('error', () => upstream.destroy());
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    } catch { upstream?.destroy(); fail(502); }
  });
  server.requestTimeout = 45_000;
  server.headersTimeout = 15_000;
  server.maxHeadersCount = 60;
  server.on('close', () => agent.destroy());
  return server;
}
