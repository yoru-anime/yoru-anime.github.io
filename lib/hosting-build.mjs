import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './source.mjs';

export async function buildHosting({ parentDirectory = path.join(ROOT, 'dist'), sourceCommit = '' } = {}) {
  await mkdir(parentDirectory, { recursive: true });
  const outputDirectory = await mkdtemp(path.join(parentDirectory, 'yoru-hosting-'));
  const entries = ['server.mjs', 'package.json', 'package-lock.json', 'deploy.config.json', 'README.md', 'THIRD_PARTY_NOTICES.md', '.env.example', '.dockerignore'];
  for (const entry of entries) await cp(path.join(ROOT, entry), path.join(outputDirectory, entry));
  await mkdir(path.join(outputDirectory, 'lib'));
  for (const entry of await readdir(path.join(ROOT, 'lib'), { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.mjs')) await cp(path.join(ROOT, 'lib', entry.name), path.join(outputDirectory, 'lib', entry.name));
  }
  await cp(path.join(ROOT, 'public'), path.join(outputDirectory, 'public'), { recursive: true });
  await mkdir(path.join(outputDirectory, 'data'));
  await cp(path.join(ROOT, 'data', 'home.json'), path.join(outputDirectory, 'data', 'home.json'));
  await mkdir(path.join(outputDirectory, 'scripts'));
  for (const entry of ['sync-catalog.mjs', 'backup-accounts.mjs']) await cp(path.join(ROOT, 'scripts', entry), path.join(outputDirectory, 'scripts', entry));
  await cp(path.join(ROOT, 'deploy'), path.join(outputDirectory, 'deploy'), { recursive: true });
  const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const manifest = { version, sourceCommit, builtAt: new Date().toISOString(), accountDatabaseIncluded: false, dependencyInstall: 'npm ci --omit=dev' };
  await writeFile(path.join(outputDirectory, 'hosting-build.json'), JSON.stringify(manifest, null, 2));
  return { outputDirectory, ...manifest };
}
