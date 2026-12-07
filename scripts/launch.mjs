import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { ROOT } from '../lib/source.mjs';
import { LOCAL_URL, VPN_URLS, HTTP_PORT } from '../lib/network.mjs';
import { ensurePublicTunnel } from '../lib/tunnel.mjs';

let url = LOCAL_URL;
async function running() {
  try {
    const data = await (await fetch(`http://127.0.0.1:${HTTP_PORT}/health`, { signal: AbortSignal.timeout(1200) })).json();
    return data.ok && data.service === 'yoru' && data.https;
  } catch { return false; }
}

if (!await running()) {
  const output = openSync(path.join(ROOT, 'server.log'), 'a');
  const errors = openSync(path.join(ROOT, 'server-error.log'), 'a');
  const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', output, errors] });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  await writeFile(path.join(ROOT, 'server.pid'), String(child.pid));
  child.unref();
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (await running()) { ready = true; break; }
    await setTimeout(200);
  }
  if (!ready) {
    console.error('Не удалось запустить YORU. Возможно, порт 4173 занят. Подробности — в server-error.log.');
    process.exit(1);
  }
}

if (process.env.YORU_LOCAL_ONLY !== '1') {
  try { url = await ensurePublicTunnel(); }
  catch (error) { console.error(`Публичная ссылка недоступна: ${error.message}\nЛокальный адрес и Radmin VPN продолжают работать.`); }
}

if (!process.env.YORU_NO_OPEN) {
  const browser = spawn('cmd.exe', ['/d', '/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
  browser.unref();
}
console.log(`YORU: ${url}\nЛокально: ${LOCAL_URL}\nRadmin VPN: ${VPN_URLS.join(', ') || 'не подключён'}`);
