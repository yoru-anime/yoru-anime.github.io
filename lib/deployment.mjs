import { readFile } from 'node:fs/promises';

export function httpsOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Deployment addresses must be HTTPS origins without paths or credentials.');
  return url.origin;
}

export async function readDeployment() {
  const config = JSON.parse(await readFile(new URL('../deploy.config.json', import.meta.url), 'utf8'));
  return {
    siteOrigin: httpsOrigin(process.env.YORU_FRONTEND_ORIGIN || config.siteOrigin),
    backendOrigin: httpsOrigin(process.env.YORU_BACKEND_ORIGIN || config.backendOrigin),
  };
}
