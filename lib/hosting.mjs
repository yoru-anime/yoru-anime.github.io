import { isIP } from 'node:net';
import { httpsOrigin } from './deployment.mjs';

const normalizedIP = value => String(value || '').replace(/^::ffff:(?=\d+\.)/, '');

export function isSecureRequest(req) {
  return Boolean(req.socket.encrypted || req.yoruHosted?.secure);
}

export function createHostedAccess(env = process.env) {
  if (!env.YORU_PUBLIC_ORIGIN) return null;
  const origin = httpsOrigin(env.YORU_PUBLIC_ORIGIN);
  const host = new URL(origin).host;
  const address = env.HOST || env.IP || '127.0.0.1';
  const port = Number(env.PORT || 8080);
  if (!isIP(address)) throw new Error('HOST/IP must be the IP address assigned by the hosting provider.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');
  const proxyAddresses = (env.YORU_PROXY_ADDRESSES || '127.0.0.1,::1').split(',').map(value => normalizedIP(value.trim()));
  if (!proxyAddresses.length || proxyAddresses.some(value => !isIP(value))) throw new Error('YORU_PROXY_ADDRESSES must contain exact proxy IP addresses.');
  const trusted = new Set(proxyAddresses);
  return {
    origin, host, address, port,
    check(req) {
      if (req.headers.host !== host) return { status: 421, error: 'Недопустимый адрес сайта.' };
      if (!trusted.has(normalizedIP(req.socket.remoteAddress))) return { status: 403, error: 'Доступ разрешён только через HTTPS-хостинг.' };
      if (req.headers['x-forwarded-proto'] !== 'https') return { status: 426, error: 'Открой сайт через HTTPS.' };
      // The configured reverse proxy must replace these headers, never append client values.
      const forwarded = req.headers['x-real-ip'];
      req.yoruHosted = { secure: true, clientAddress: typeof forwarded === 'string' && isIP(forwarded) ? forwarded : normalizedIP(req.socket.remoteAddress) };
      return null;
    },
  };
}

export function createVercelAccess(env = process.env, { backendOrigin = '' } = {}) {
  if (env.VERCEL !== '1') return null;
  if (!env.YORU_PUBLIC_ORIGIN || !env.YORU_DATABASE_URL || !/^[a-f0-9]{64}$/.test(env.YORU_MEDIA_SECRET || '')) throw new Error('Vercel requires a public origin, persistent database and a stable 32-byte media signing secret.');
  const origin = httpsOrigin(env.YORU_PUBLIC_ORIGIN);
  const host = new URL(origin).host;
  const hosts = new Set([host]);
  if (backendOrigin) hosts.add(new URL(httpsOrigin(backendOrigin)).host);
  return {
    origin, host,
    check(req) {
      if (!hosts.has(req.headers.host)) return { status: 421, error: 'Недопустимый адрес сайта.' };
      if (req.headers['x-forwarded-proto'] !== 'https') return { status: 426, error: 'Открой сайт через HTTPS.' };
      // These headers are supplied/overwritten by Vercel's ingress. This branch
      // is enabled only inside the platform, never by a request header.
      const forwarded = req.headers['x-vercel-forwarded-for'];
      if (typeof forwarded !== 'string' || !isIP(forwarded)) return { status: 403, error: 'Не удалось проверить адрес запроса.' };
      req.yoruHosted = { secure: true, clientAddress: forwarded };
      return null;
    },
  };
}
