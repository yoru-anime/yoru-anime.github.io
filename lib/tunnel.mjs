import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openSync, closeSync } from 'node:fs';
import { readFile, writeFile, rename, mkdir, access, rm } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import path from 'node:path';
import { ROOT } from './source.mjs';
import { HTTPS_PORT } from './network.mjs';
import { TUNNEL_STATE, tunnelState, publicURL, processRunning } from './public-access.mjs';
import { TUNNL_HOST_KEY, TUNNL_LIFETIME_MS } from './tunnl.mjs';

async function saveState(state) {
  const temporary = `${TUNNEL_STATE}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(temporary, TUNNEL_STATE);
}

function stopTunnel(state) {
  for (const pid of [state?.clientPid, state?.pid]) {
    if (processRunning(pid)) { try { process.kill(pid); } catch {} }
  }
}

async function ensureFxTunnel(existing, config) {
  const binary = process.env.FXTUNNEL_BINARY || config.binary || path.join(process.env.LOCALAPPDATA || '', 'fxTunnel', 'fxtunnel.exe');
  try { await access(binary); } catch { throw new Error('Клиент fxTunnel не найден. Установите его с fxtun.ru или задайте FXTUNNEL_BINARY.'); }
  const subdomain = process.env.YORU_FXTUNNEL_SUBDOMAIN || config.subdomain || '';
  if (subdomain && !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(subdomain)) throw new Error('Недопустимый поддомен fxTunnel.');
  await mkdir(path.dirname(TUNNEL_STATE), { recursive: true });
  const logPath = path.join(ROOT, 'fxtunnel.log');
  const output = openSync(logPath, 'w');
  let child;
  try {
    child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'fxtunnel-runner.mjs'), binary, String(HTTPS_PORT), subdomain], { cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', output, output] });
  } finally { closeSync(output); }
  let spawnError;
  child.on('error', error => { spawnError = error; });
  child.unref();
  const state = { provider: 'fxtunnel', pid: child.pid, originPort: HTTPS_PORT, startedAt: new Date().toISOString(), url: null };
  let confirmed = false;
  let published = false;
  let lastError = '';
  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      const log = await readFile(logPath, 'utf8');
      const started = log.match(/^YORU_FXTUN_START (.+)$/m);
      if (started) Object.assign(state, JSON.parse(started[1]));
      if (!processRunning(child.pid)) throw new Error('fxTunnel не подключился. Если вход ещё не выполнен, запустите scripts\\login-fxtunnel.cmd. Подробности — в fxtunnel.log.');
      const ready = log.match(/^YORU_FXTUN_READY (.+)$/m);
      if (ready && !state.url) {
        const data = JSON.parse(ready[1]);
        const url = publicURL(data.url);
        if (!url || !new URL(url).hostname.endsWith('.fxtun.ru') || !Number.isInteger(data.bridgePort) || !Number.isInteger(data.clientPid)) throw new Error('fxTunnel вернул недопустимый адрес.');
        Object.assign(state, data, { url });
        await saveState(state);
        published = true;
      }
      if (state.url) {
        try {
          const response = await fetch(`${state.url}/health`, { signal: AbortSignal.timeout(8000), cache: 'no-store', headers: { 'X-FxTunnel-Skip-Warning': '1' } });
          const health = response.ok ? await response.json() : null;
          if (!response.ok) { lastError = `HTTP ${response.status}`; await response.body?.cancel(); }
          if (health?.service === 'yoru' && health.https) {
            await writeFile(path.join(ROOT, 'public-url.txt'), `${state.url}\n\nПубличная HTTPS-ссылка YORU через fxTunnel. Radmin VPN и установка сертификата не нужны.\nПри первом открытии подтвердите переход на странице fxTunnel.\nКлиент переподключается при обрыве; компьютер и сервер должны оставаться включёнными.\nПоддомен задан в private/public-tunnel.json; для закрепления зарезервируйте его в аккаунте fxTunnel.\nПовторный запуск: start-yoru.cmd. Лог: fxtunnel.log.\n`, 'utf8');
            confirmed = true;
            if (existing && existing.pid !== state.pid) stopTunnel(existing);
            return state.url;
          }
        } catch (error) { lastError = error.cause?.code || error.message; }
      }
      await setTimeout(500);
    }
    throw new Error(`fxTunnel не ответил${lastError ? ` (${lastError})` : ''}. Подробности — в fxtunnel.log.`);
  } finally {
    if (!confirmed) {
      stopTunnel(state);
      if (published) {
        if (existing) await saveState(existing);
        else await rm(TUNNEL_STATE, { force: true });
      }
    }
  }
}

async function ensureTunnlTunnel(existing) {
  const binary = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
  try { await access(binary); } catch { throw new Error('Не найден клиент OpenSSH для Windows.'); }
  await mkdir(path.dirname(TUNNEL_STATE), { recursive: true });
  const identity = path.join(ROOT, 'private', 'tunnl_ed25519');
  try { await access(identity); }
  catch { await promisify(execFile)(path.join(path.dirname(binary), 'ssh-keygen.exe'), ['-t', 'ed25519', '-N', '', '-f', identity, '-C', 'YORU-tunnl'], { windowsHide: true }); }
  const knownHosts = path.join(ROOT, 'private', 'tunnl_known_hosts');
  try { await writeFile(knownHosts, `${TUNNL_HOST_KEY}\n`, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await readFile(knownHosts, 'utf8')).split(/\r?\n/).includes(TUNNL_HOST_KEY)) throw new Error('Ключ SSH-сервера tunnl.gg отличается от опубликованного. Проверьте private/tunnl_known_hosts.');
  }
  const logPath = path.join(ROOT, 'tunnl.log');
  const output = openSync(logPath, 'w');
  let child;
  try {
    child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'tunnl-runner.mjs'), binary, String(HTTPS_PORT), identity, knownHosts], { cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', output, output] });
  } finally { closeSync(output); }
  let spawnError;
  child.on('error', error => { spawnError = error; });
  child.unref();
  const state = { provider: 'tunnl', pid: child.pid, originPort: HTTPS_PORT, startedAt: new Date().toISOString(), url: null };
  let confirmed = false;
  let published = false;
  let lastError = '';
  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      const log = await readFile(logPath, 'utf8');
      const started = log.match(/^YORU_TUNNL_START (.+)$/m);
      if (started) Object.assign(state, JSON.parse(started[1]));
      if (!processRunning(child.pid)) throw new Error('tunnl.gg не подключился. Подробности — в tunnl.log.');
      const ready = log.match(/^YORU_TUNNL_READY (.+)$/m);
      if (ready && !state.url) {
        const data = JSON.parse(ready[1]);
        const url = publicURL(data.url);
        if (!url || !new URL(url).hostname.endsWith('.tunnl.gg') || !Number.isInteger(data.bridgePort) || !Number.isInteger(data.clientPid)) throw new Error('tunnl.gg вернул недопустимый адрес.');
        Object.assign(state, data, { url });
        await saveState(state);
        published = true;
      }
      if (state.url) {
        try {
          const response = await fetch(`${state.url}/health`, { signal: AbortSignal.timeout(8000), cache: 'no-store', headers: { 'tunnl-skip-browser-warning': '1' } });
          const health = response.ok ? await response.json() : null;
          if (!response.ok) { lastError = `HTTP ${response.status}`; await response.body?.cancel(); }
          if (health?.service === 'yoru' && health.https) {
            await writeFile(path.join(ROOT, 'public-url.txt'), `${state.url}\n\nПубличная HTTPS-ссылка YORU через tunnl.gg. Radmin VPN и установка сертификата не нужны.\nПри первом открытии подтвердите переход на странице tunnl.gg.\nБесплатный лимит: 5 ГБ в сутки на IP; до 24 часов на сеанс, отключение после 2 часов без запросов.\nПри разрыве снова откройте ярлык YORU: анонимный адрес изменится. Лог: tunnl.log.\nКомпьютер и сервер должны оставаться включёнными.\n`, 'utf8');
            confirmed = true;
            if (existing && existing.pid !== state.pid) stopTunnel(existing);
            return state.url;
          }
        } catch (error) { lastError = error.cause?.code || error.message; }
      }
      await setTimeout(500);
    }
    throw new Error(`tunnl.gg не ответил${lastError ? ` (${lastError})` : ''}. Подробности — в tunnl.log.`);
  } finally {
    if (!confirmed) {
      stopTunnel(state);
      if (published) {
        if (existing) await saveState(existing);
        else await rm(TUNNEL_STATE, { force: true });
      }
    }
  }
}

export async function ensurePublicTunnel() {
  const existing = await tunnelState();
  const config = await readFile(path.join(ROOT, 'private', 'public-tunnel.json'), 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT') return {}; throw error; });
  const provider = process.env.YORU_TUNNEL_PROVIDER || config.provider || 'pinggy';
  if (!['pinggy', 'fxtunnel', 'tunnl'].includes(provider)) throw new Error('Неизвестный провайдер публичного туннеля.');
  if (existing?.provider === provider && existing.originPort === HTTPS_PORT
    && (provider === 'fxtunnel' || Date.now() - Date.parse(existing.startedAt) < (provider === 'tunnl' ? TUNNL_LIFETIME_MS - 60_000 : 60 * 60_000))) return existing.url;
  if (provider === 'fxtunnel') return ensureFxTunnel(existing, config);
  if (provider === 'tunnl') return ensureTunnlTunnel(existing);
  const binary = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
  try { await access(binary); } catch { throw new Error('Не найден клиент OpenSSH для Windows.'); }
  await mkdir(path.dirname(TUNNEL_STATE), { recursive: true });
  const identity = path.join(ROOT, 'private', 'tunnel_ed25519');
  try { await access(identity); }
  catch { await promisify(execFile)(path.join(path.dirname(binary), 'ssh-keygen.exe'), ['-t', 'ed25519', '-N', '', '-f', identity, '-C', 'YORU-public-tunnel'], { windowsHide: true }); }
  const logPath = path.join(ROOT, 'tunnel.log');
  await writeFile(path.join(ROOT, 'public-url.txt'), 'Запускаем публичный HTTPS-туннель YORU…\nЛокальный адрес и Radmin VPN доступны независимо от туннеля.\n', 'utf8');
  const output = openSync(logPath, 'w');
  const child = spawn(binary, [
    '-tt', '-p', '443', '-R', `0:127.0.0.1:${HTTPS_PORT}`,
    '-i', identity, '-o', 'IdentitiesOnly=yes',
    '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
    '-o', 'ConnectTimeout=15', '-o', 'StrictHostKeyChecking=accept-new',
    '-o', `UserKnownHostsFile=${path.join(ROOT, 'private', 'pinggy_known_hosts')}`,
    'free.pinggy.io', 'x:localServerTls:localhost', 'x:https',
  ], { cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', output, output] });
  closeSync(output);
  let spawnError;
  child.on('error', error => { spawnError = error; });
  child.unref();
  const state = { provider: 'pinggy', pid: child.pid, originPort: HTTPS_PORT, startedAt: new Date().toISOString(), url: null };
  let confirmed = false;
  let published = false;
  let lastError = '';
  let successes = 0;
  const deadline = Date.now() + 120_000;
  try {
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      if (!processRunning(child.pid)) throw new Error('SSH-туннель завершился. Подробности — в tunnel.log.');
      const log = await readFile(logPath, 'utf8');
      const found = log.match(/https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.(?:run\.pinggy-free\.link|a\.free\.pinggy\.link|a\.pinggy\.link)\b/);
      if (found && !state.url) {
        state.url = publicURL(found[0]);
        await saveState(state);
        published = true;
      }
      if (state.url) {
        try {
          const response = await fetch(`${state.url}/health`, { signal: AbortSignal.timeout(6000), cache: 'no-store' });
          let health;
          if (!response.ok) { lastError = `HTTP ${response.status}`; await response.body?.cancel(); }
          else health = await response.json();
          if (health?.service === 'yoru' && health.https) {
            if (++successes < 3) { await setTimeout(1000); continue; }
            await writeFile(path.join(ROOT, 'public-url.txt'), `${state.url}\n\nПубличная HTTPS-ссылка YORU. Radmin VPN и установка сертификата не нужны.\nПри первом открытии Pinggy покажет страницу подтверждения перехода.\nБесплатный туннель действует до 60 минут; затем снова откройте ярлык YORU.\nПосле пересоздания туннеля адрес меняется. Запуск: start-yoru.cmd.\nКомпьютер и сервер должны оставаться включёнными.\n`, 'utf8');
            confirmed = true;
            if (existing && existing.pid !== state.pid) stopTunnel(existing);
            return state.url;
          }
          successes = 0;
        } catch (error) { successes = 0; lastError = error.cause?.code || error.message; }
      }
      await setTimeout(500);
    }
    throw new Error(`Публичный туннель не ответил${lastError ? ` (${lastError})` : ''}. Подробности — в tunnel.log.`);
  } finally {
    if (!confirmed) {
      if (processRunning(child.pid)) child.kill();
      if (published) {
        if (existing) await saveState(existing);
        else await rm(TUNNEL_STATE, { force: true });
      }
      await writeFile(path.join(ROOT, 'public-url.txt'), 'Публичный туннель недоступен. Повторите запуск start-yoru.cmd.\nЛокальный адрес и Radmin VPN продолжают работать. Подробности — в tunnel.log.\n', 'utf8');
    }
  }
}
