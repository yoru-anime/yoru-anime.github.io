'use strict';

const deploymentConfig = JSON.parse(document.getElementById('deployment-config')?.textContent || '{}');
const BACKEND_ORIGIN = deploymentConfig.backendOrigin ? new URL(deploymentConfig.backendOrigin).origin : location.origin;
const CROSS_ORIGIN_BACKEND = BACKEND_ORIGIN !== location.origin;

function backendURL(route) {
  const url = new URL(route, BACKEND_ORIGIN);
  if (url.origin !== BACKEND_ORIGIN || !/^\/(?:account|data|media)\//.test(url.pathname) && url.pathname !== '/health') throw new Error('Недопустимый адрес запроса.');
  return url.href;
}

function backendHeaders() {
  if (!CROSS_ORIGIN_BACKEND) return {};
  const host = new URL(BACKEND_ORIGIN).hostname;
  if (host.endsWith('.tunnl.gg')) return { 'tunnl-skip-browser-warning': '1' };
  if (host.endsWith('.fxtun.ru')) return { 'X-FxTunnel-Skip-Warning': '1' };
  return {};
}

function backendFetch(route, options = {}) {
  const url = backendURL(route);
  const headers = new Headers(backendHeaders());
  new Headers(options.headers).forEach((value, name) => headers.set(name, value));
  return fetch(url, { ...options, headers, credentials: new URL(url).pathname.startsWith('/account/') ? 'include' : 'omit' });
}

function setupMediaRequest(xhr, url) {
  if (new URL(url).origin !== BACKEND_ORIGIN) return;
  for (const [name, value] of Object.entries(backendHeaders())) xhr.setRequestHeader(name, value);
}
