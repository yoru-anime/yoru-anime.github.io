import { execFileSync } from 'node:child_process';
import { buildHosting } from '../lib/hosting-build.mjs';
import { ROOT } from '../lib/source.mjs';

let sourceCommit = '';
try { sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* Git is optional for an upload artifact. */ }
console.log(JSON.stringify(await buildHosting({ sourceCommit }), null, 2));
