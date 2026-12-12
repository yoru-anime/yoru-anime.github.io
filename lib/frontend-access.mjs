import { httpsOrigin } from './deployment.mjs';
import { isSecureRequest } from './hosting.mjs';

export function appendVary(res, name) {
  const values = String(res.getHeader?.('Vary') || '').split(',').map(value => value.trim()).filter(Boolean);
  if (!values.some(value => value.toLowerCase() === name.toLowerCase())) values.push(name);
  res.setHeader('Vary', values.join(', '));
}

export function isFrontendRequest(req, frontendOrigin) {
  return Boolean(frontendOrigin && isSecureRequest(req) && req.headers.origin === frontendOrigin && req.headers.origin !== `https://${req.headers.host}`);
}

export function createFrontendAccess(value) {
  const origin = httpsOrigin(value);
  const allowedHeaders = new Set(['content-type', 'x-yoru-request', 'x-csrf-token', 'x-yoru-age', 'range', 'tunnl-skip-browser-warning', 'x-fxtunnel-skip-warning']);
  return {
    origin,
    check(req, res, pathname) {
      if (!/^\/(?:account|data|media)\//.test(pathname) && pathname !== '/health') return null;
      appendVary(res, 'Origin');
      const foreign = req.headers.origin && req.headers.origin !== `https://${req.headers.host}`;
      const trusted = isFrontendRequest(req, origin);
      if (foreign && !trusted) return { status: 403, error: 'Запрос с другого сайта запрещён.' };
      if (trusted) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        if (pathname.startsWith('/account/')) res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
      }
      if (req.method !== 'OPTIONS') return null;
      const method = req.headers['access-control-request-method'];
      const methods = pathname === '/account/me' ? ['GET'] : pathname === '/account/library' ? ['PUT'] : pathname.startsWith('/account/') ? ['POST'] : ['GET', 'HEAD'];
      const headers = String(req.headers['access-control-request-headers'] || '').split(',').map(header => header.trim().toLowerCase()).filter(Boolean);
      if (!trusted || !methods.includes(method) || !headers.every(header => allowedHeaders.has(header))) return { status: 403, error: 'Этот запрос не разрешён.' };
      res.setHeader('Access-Control-Allow-Methods', methods.join(', '));
      res.setHeader('Access-Control-Allow-Headers', [...allowedHeaders].join(', '));
      res.setHeader('Access-Control-Max-Age', '86400');
      appendVary(res, 'Access-Control-Request-Method');
      appendVary(res, 'Access-Control-Request-Headers');
      return { status: 204 };
    },
  };
}
