import os from 'node:os';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import selfsigned from 'selfsigned';
import { ROOT } from './source.mjs';

export const HTTP_PORT = Number(process.env.PORT) || 4173;
export const HTTPS_PORT = Number(process.env.HTTPS_PORT) || HTTP_PORT + 1;
const vpnAddresses = Object.entries(os.networkInterfaces()).filter(([name]) => /radmin/i.test(name)).flatMap(([, addresses]) => addresses.filter(address => address.family === 'IPv4' && !address.internal).map(address => address.address));
export const BIND_ADDRESSES = [...new Set(process.env.HOST ? [process.env.HOST] : ['127.0.0.1', ...vpnAddresses])];
export const LOCAL_URL = `https://127.0.0.1:${HTTPS_PORT}`;
export const VPN_URLS = vpnAddresses.map(address => `https://${address}:${HTTPS_PORT}`);
export const ALLOWED_HOSTS = new Set(['127.0.0.1', 'localhost', ...BIND_ADDRESSES.filter(host => host !== '0.0.0.0'), ...vpnAddresses]);

export async function getTLS() {
  const directory = path.join(ROOT, 'private');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const keyPath = path.join(directory, 'localhost-key.pem');
  const certPath = path.join(directory, 'localhost-cert.pem');
  const names = [...ALLOWED_HOSTS];
  let key, cert;
  try {
    [key, cert] = await Promise.all([readFile(keyPath, 'utf8'), readFile(certPath, 'utf8')]);
    const certificate = new X509Certificate(cert);
    if (Date.parse(certificate.validTo) - Date.now() < 7 * 24 * 60 * 60_000 || names.some(name => name === 'localhost' ? !certificate.checkHost(name) : !certificate.checkIP(name))) key = null;
  } catch { key = null; }
  if (!key) {
    const generated = await selfsigned.generate([{ name: 'commonName', value: 'YORU Home Cinema' }], {
      keySize: 2048, algorithm: 'sha256', notAfterDate: new Date(Date.now() + 365 * 24 * 60 * 60_000),
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: names.map(name => name === 'localhost' ? { type: 2, value: name } : { type: 7, ip: name }) },
      ],
    });
    key = generated.private;
    cert = generated.cert;
    await writeFile(keyPath, key, { mode: 0o600 });
    await writeFile(certPath, cert, { mode: 0o600 });
  }
  const certificate = new X509Certificate(cert);
  await writeFile(path.join(ROOT, 'YORU-certificate.cer'), certificate.raw);
  await writeFile(path.join(ROOT, 'connection.txt'), `YORU\n\nНа этом компьютере: ${LOCAL_URL}\nДля друзей в той же сети Radmin VPN: ${VPN_URLS.join(', ') || 'Radmin VPN не подключён'}\n\nДрузья должны быть подключены к той же сети Radmin VPN.\n\nHTTPS-сертификат выпущен этим компьютером. SHA-256:\n${certificate.fingerprint256}\n\nЕсли браузер не доверяет сертификату, передайте другу только YORU-certificate.cer и сверьте этот отпечаток. Для установки в Windows: открыть файл сертификата, нажать «Установить сертификат», выбрать «Текущий пользователь», затем «Поместить все сертификаты в следующее хранилище» → «Доверенные корневые центры сертификации».\n\nЗакрытый ключ и папку private передавать нельзя. Сайт работает, пока включены компьютер, Radmin VPN и сервер YORU.\n`, 'utf8');
  return { key, cert };
}
