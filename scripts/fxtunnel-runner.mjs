import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';
import { createFxTunnelBridge } from '../lib/fxtunnel-bridge.mjs';
import { publicURL } from '../lib/public-access.mjs';

const [binary, port, subdomain] = process.argv.slice(2);
const originPort = Number(port);
if (!binary || !Number.isInteger(originPort) || originPort < 1 || originPort > 65535) throw new Error('Invalid fxTunnel launch parameters');
const ca = await readFile(path.join(ROOT, 'private', 'localhost-cert.pem'));
const bridge = createFxTunnelBridge({ originPort, ca });
await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(0, '127.0.0.1', resolve); });
const bridgePort = bridge.address().port;
// The inspector can record account request bodies, so keep it disabled.
const child = spawn(binary, ['http', String(bridgePort), '--no-inspect', '--log-format', 'json', ...(subdomain ? ['--domain', subdomain] : [])], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
console.log(`YORU_FXTUN_START ${JSON.stringify({ bridgePort, clientPid: child.pid })}`);
let stopping = false;
let announced = false;
let tail = '';
function output(chunk) {
  const text = chunk.toString();
  process.stdout.write(text);
  tail = (tail + text.replace(/\x1b\[[0-9;]*m/g, '')).slice(-12_000);
  const found = tail.match(/https:\/\/[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?\.fxtun\.ru\b/);
  if (found && !announced && publicURL(found[0])) {
    announced = true;
    console.log(`\nYORU_FXTUN_READY ${JSON.stringify({ url: publicURL(found[0]), bridgePort, clientPid: child.pid })}`);
  }
}
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  child.kill();
  bridge.close();
  bridge.closeAllConnections();
}
child.stdout.on('data', output);
child.stderr.on('data', output);
child.on('error', error => { console.error(error.message); stop(1); });
child.on('exit', code => stop(code ?? 1));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
