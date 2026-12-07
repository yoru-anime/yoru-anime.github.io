import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { ROOT } from './source.mjs';

export const TUNNEL_STATE = path.join(ROOT, 'private', 'tunnel.json');

export function publicURL(value) {
  try {
    const url = new URL(value);
    const allowed = /^[a-z0-9]+(?:-[a-z0-9]+)*\.(?:run\.pinggy-free\.link|a\.free\.pinggy\.link|a\.pinggy\.link)$/.test(url.hostname)
      || /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?\.fxtun\.ru$/.test(url.hostname)
      || /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.tunnl\.gg$/.test(url.hostname);
    return url.protocol === 'https:' && allowed && !url.port && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash ? url.origin : null;
  } catch { return null; }
}

export function processRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export async function tunnelState() {
  try {
    const state = JSON.parse(await readFile(TUNNEL_STATE, 'utf8'));
    const url = publicURL(state.url);
    const provider = url && (new URL(url).hostname.endsWith('.tunnl.gg') ? 'tunnl' : new URL(url).hostname.endsWith('.fxtun.ru') ? 'fxtunnel' : 'pinggy');
    return url && state.provider === provider && processRunning(state.pid) ? { ...state, url } : null;
  } catch { return null; }
}

export function isTunnelRequest(req, state) {
  return Boolean(state && req.socket.encrypted && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && req.socket.localPort === state.originPort && req.headers.host === new URL(state.url).host);
}

export function clientAddress(req) {
  if (req.yoruHosted?.secure) return req.yoruHosted.clientAddress;
  // Only use a forwarding header for a provider whose edge overwrites it.
  // Other public providers share the auth rate limit instead of trusting visitors.
  const forwarded = req.tunnelProvider === 'pinggy' ? req.headers['x-forwarded-for']?.split(',').at(-1)?.trim()
    : ['fxtunnel', 'tunnl'].includes(req.tunnelProvider) ? undefined : req.headers['cf-connecting-ip'];
  return req.publicTunnel && typeof forwarded === 'string' && isIP(forwarded) ? forwarded : req.socket.remoteAddress || 'unknown';
}
