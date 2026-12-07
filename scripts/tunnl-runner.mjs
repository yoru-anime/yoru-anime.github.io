import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';
import { createHttpTunnelBridge } from '../lib/http-tunnel-bridge.mjs';
import { publicURL } from '../lib/public-access.mjs';
import { tunnlSshArgs } from '../lib/tunnl.mjs';

const [binary, port, identity, knownHosts] = process.argv.slice(2);
const originPort = Number(port);
if (!binary || !identity || !knownHosts || !Number.isInteger(originPort) || originPort < 1 || originPort > 65535) throw new Error('Invalid tunnl.gg launch parameters');
const ca = await readFile(path.join(ROOT, 'private', 'localhost-cert.pem'));
const bridge = createHttpTunnelBridge({ originPort, ca, provider: 'tunnl' });
await new Promise((resolve, reject) => { bridge.once('error', reject); bridge.listen(0, '127.0.0.1', resolve); });
const bridgePort = bridge.address().port;
// An anonymous connection has no dashboard request inspector.
const child = spawn(binary, tunnlSshArgs({ identity, knownHosts, bridgePort }), { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
console.log(`YORU_TUNNL_START ${JSON.stringify({ bridgePort, clientPid: child.pid })}`);
let stopping = false;
let announced = false;
let tail = '';
child.stdout.on('data', chunk => {
  if (announced) return; // Do not persist visitor URLs or account request logs.
  tail = (tail + chunk.toString()).slice(-12_000);
  const found = tail.match(/https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.tunnl\.gg\b/);
  if (found && publicURL(found[0])) {
    announced = true;
    console.log(`YORU_TUNNL_READY ${JSON.stringify({ url: publicURL(found[0]), bridgePort, clientPid: child.pid })}`);
  }
});
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  if (child.exitCode === null) child.kill();
  bridge.close();
  bridge.closeAllConnections();
}
child.stderr.on('data', chunk => process.stderr.write(chunk));
child.on('error', error => { console.error(error.message); stop(1); });
child.on('exit', code => { console.log(`YORU_TUNNL_EXIT ${code}`); stop(code ?? 1); });
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
