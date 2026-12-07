import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { buildPages } from '../lib/pages.mjs';

test('Pages build is a standalone website with strict CSP and no server or private files', async t => {
  const outputDirectory = await mkdtemp(path.join(os.tmpdir(), 'yoru-pages-artifact-'));
  t.after(() => rm(outputDirectory, { recursive: true, force: true }));
  const deployment = { siteOrigin: 'https://yoru-anime.github.io', backendOrigin: 'https://backend.example' };
  await buildPages({ outputDirectory, deployment, sourceCommit: 'test-commit' });
  assert.deepEqual((await readdir(outputDirectory)).sort(), ['.nojekyll', '404.html', 'application.js', 'assets', 'build.json', 'index.html', 'vendor']);
  const html = await readFile(path.join(outputDirectory, 'index.html'), 'utf8');
  assert.match(html, /<h1 id="hero-title">/);
  assert.match(html, /id="home-bootstrap"/);
  assert.match(html, /id="deployment-config"[^>]*>\{"backendOrigin":"https:\/\/backend.example"\}/);
  assert.match(html, /connect-src 'self' https:\/\/backend.example/);
  assert.match(html, /script-src 'self' 'sha256-/);
  assert.match(html, /frame-src 'none'/);
  assert.doesNotMatch(html, /<!--yoru:|unsafe-inline|localhost-key|accounts\.sqlite/);
  new vm.Script(await readFile(path.join(outputDirectory, 'application.js'), 'utf8'));
  assert.ok((await readFile(path.join(outputDirectory, 'vendor', 'hls.min.js'))).length > 100000);
  assert.match(await readFile(path.join(outputDirectory, 'vendor', 'hls.js-LICENSE.txt'), 'utf8'), /Apache License/);
  const manifest = JSON.parse(await readFile(path.join(outputDirectory, 'build.json'), 'utf8'));
  assert.equal(manifest.sourceCommit, 'test-commit');
  assert.equal(manifest.backendOrigin, deployment.backendOrigin);
});
