import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { isIP } from 'node:net';
import { ROOT } from '../lib/source.mjs';
import { buildPages } from '../lib/pages.mjs';
import { readDeployment } from '../lib/deployment.mjs';
import { tunnelState } from '../lib/public-access.mjs';

const run = (command, args, cwd = ROOT, input) => execFileSync(command, args, { cwd, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
if (run('git', ['status', '--porcelain'])) throw new Error('Commit the source changes before publishing Pages.');
const sourceCommit = run('git', ['rev-parse', 'HEAD']);
const remote = run('git', ['remote', 'get-url', 'origin']);
const repository = remote.match(/^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/)?.[1];
if (!repository) throw new Error('An HTTPS GitHub origin is required.');
const config = await readDeployment();
const backendIP = process.env.YORU_TEST_BACKEND_IP || '';
if (backendIP && (!process.argv.includes('--browser-check') || isIP(backendIP) !== 4)) throw new Error('YORU_TEST_BACKEND_IP requires --browser-check and an IPv4 address.');
const tunnel = await tunnelState();
const useTunnel = process.argv.includes('--tunnel');
if (useTunnel && !tunnel) throw new Error('No active public tunnel was found.');
const build = await buildPages({ sourceCommit, deployment: { ...config, backendOrigin: useTunnel ? tunnel.url : config.backendOrigin } });
if (process.argv.includes('--browser-check')) {
  // Some desktop networks reach Vercel in Chrome while Node TCP connections
  // time out. Verify the same backend through real browser CORS in that case.
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: backendIP ? [`--host-resolver-rules=MAP ${new URL(build.backendOrigin).hostname} ${backendIP}`] : [] });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route(`${build.siteOrigin}/`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>YORU deployment check</title>' }));
    await page.goto(build.siteOrigin);
    const checked = await page.evaluate(async ({ backendOrigin }) => {
      const response = await fetch(`${backendOrigin}/health`, { signal: AbortSignal.timeout(20000) });
      if (!response.ok || !(await response.json()).ok) return false;
      // A fresh, empty browser context has no account cookie. A readable 401
      // proves that the browser's real PUT preflight and credential CORS pass.
      const library = await fetch(`${backendOrigin}/account/library`, { method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-Yoru-Request': '1', 'X-CSRF-Token': 'deployment-check' }, body: '{}', signal: AbortSignal.timeout(20000) });
      return library.status === 401 && typeof (await library.json()).error === 'string';
    }, build);
    if (!checked) throw new Error('The backend failed the browser health or credential CORS check.');
  } finally { await browser.close(); }
} else {
  const response = await fetch(`${build.backendOrigin}/health`, { headers: { Origin: build.siteOrigin, 'tunnl-skip-browser-warning': '1', 'X-FxTunnel-Skip-Warning': '1' }, signal: AbortSignal.timeout(20000) });
  if (!response.ok || response.headers.get('access-control-allow-origin') !== build.siteOrigin || !(await response.json()).ok) throw new Error('The backend is not ready for this Pages origin.');
  const preflight = await fetch(`${build.backendOrigin}/account/library`, { method: 'OPTIONS', redirect: 'manual', headers: { Origin: build.siteOrigin, 'User-Agent': 'Mozilla/5.0 Yoru Deployment Check', 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'content-type,x-yoru-request,x-csrf-token' }, signal: AbortSignal.timeout(20000) });
  if (preflight.status !== 204 || preflight.headers.get('access-control-allow-origin') !== build.siteOrigin || preflight.headers.get('access-control-allow-credentials') !== 'true') throw new Error('The public backend must accept browser CORS preflights without redirects before Pages can be published.');
}
const temporaryRoot = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Temp', 'opencode') : os.tmpdir();
await mkdir(temporaryRoot, { recursive: true });
const directory = await mkdtemp(path.join(temporaryRoot, 'yoru-pages-publish-'));
const existing = run('git', ['ls-remote', '--heads', remote, 'gh-pages']);
if (existing) {
  run('git', ['clone', '--single-branch', '--branch', 'gh-pages', remote, directory]);
  run('git', ['rm', '-r', '--ignore-unmatch', '.'], directory);
} else {
  run('git', ['init', '--initial-branch=gh-pages', directory]);
  run('git', ['remote', 'add', 'origin', remote], directory);
}
run('git', ['config', 'user.name', run('git', ['config', 'user.name'])], directory);
run('git', ['config', 'user.email', run('git', ['config', 'user.email'])], directory);
run('git', ['config', 'core.autocrlf', 'false'], directory);
await cp(build.outputDirectory, directory, { recursive: true });
run('git', ['add', '--all'], directory);
run('git', ['commit', '-m', `Deploy YORU from ${sourceCommit.slice(0, 7)}`], directory);
console.log(run('git', ['push', '--set-upstream', 'origin', 'gh-pages'], directory));
run('gh', ['api', `repos/${repository}/pages`, '--method', 'PUT', '--input', '-'], ROOT, JSON.stringify({ build_type: 'legacy', source: { branch: 'gh-pages', path: '/' } }));
run('gh', ['api', `repos/${repository}/pages/builds`, '--method', 'POST']);
const settings = JSON.parse(run('gh', ['api', `repos/${repository}/pages`]));
console.log(JSON.stringify({ site: settings.html_url, sourceCommit, deploymentCommit: run('git', ['rev-parse', 'HEAD'], directory), branch: settings.source.branch, backend: build.backendOrigin, backendIP: backendIP || null }, null, 2));
