import { mkdir, readFile, writeFile, cp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ROOT } from './source.mjs';
import { createPage } from './page.mjs';
import { createApplication } from './application.mjs';
import { httpsOrigin, readDeployment } from './deployment.mjs';

export async function buildPages({ outputDirectory = path.join(ROOT, 'dist', 'pages'), deployment, sourceCommit = process.env.GITHUB_SHA || '' } = {}) {
  deployment ||= await readDeployment();
  const siteOrigin = httpsOrigin(deployment.siteOrigin);
  const backendOrigin = httpsOrigin(deployment.backendOrigin);
  const publicDirectory = path.join(ROOT, 'public');
  const [page, application, home] = await Promise.all([
    createPage(publicDirectory),
    createApplication(publicDirectory),
    readFile(path.join(ROOT, 'data', 'home.json'), 'utf8').then(JSON.parse),
  ]);
  const version = createHash('sha256').update(application).digest('hex').slice(0, 16);
  const policy = `default-src 'self'; script-src 'self' ${page.scriptHash}; style-src 'self' ${page.styleHash}; img-src 'self' https://cdn.anilibria.top https://cdn.aniliberty.top https://cache.dreamerscast.com https://anidub.com https://www.anidub.com data:; font-src 'self'; media-src 'self' ${backendOrigin} blob:; connect-src 'self' ${backendOrigin}; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests`;
  const html = page.render(home, { backendOrigin })
    .replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}">\n    <meta name="referrer" content="strict-origin-when-cross-origin">`)
    .replace('src="/application.js"', `src="/application.js?v=${version}"`);
  await mkdir(path.join(outputDirectory, 'vendor'), { recursive: true });
  await Promise.all([
    writeFile(path.join(outputDirectory, 'index.html'), html),
    writeFile(path.join(outputDirectory, '404.html'), html),
    writeFile(path.join(outputDirectory, 'application.js'), application),
    cp(path.join(publicDirectory, 'player.js'), path.join(outputDirectory, 'player.js')),
    writeFile(path.join(outputDirectory, '.nojekyll'), ''),
    writeFile(path.join(outputDirectory, 'build.json'), JSON.stringify({ siteOrigin, backendOrigin, application: version, sourceCommit, builtAt: new Date().toISOString() }, null, 2)),
    cp(path.join(publicDirectory, 'assets'), path.join(outputDirectory, 'assets'), { recursive: true }),
    cp(path.join(ROOT, 'node_modules', 'hls.js', 'dist', 'hls.min.js'), path.join(outputDirectory, 'vendor', 'hls.min.js')),
    cp(path.join(ROOT, 'node_modules', 'hls.js', 'LICENSE'), path.join(outputDirectory, 'vendor', 'hls.js-LICENSE.txt')),
  ]);
  return { outputDirectory, siteOrigin, backendOrigin, application: version, sourceCommit };
}
