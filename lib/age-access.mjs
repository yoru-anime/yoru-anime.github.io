import { createHmac, timingSafeEqual } from 'node:crypto';
import { SourceError } from './source.mjs';

const LIFETIME = 12 * 60 * 60_000;

export function minimumAge(value) {
  const label = String(value || '').normalize('NFKC').trim();
  if (/^(?:R\+|Rx|R18|NC[- ]?17)(?:\s|$|\+)/i.test(label)) return 18;
  const match = label.match(/(?:^|\D)(0|6|12|13|14|16|17|18|21)\s*\+/);
  return match ? Number(match[1]) : null;
}

export function needsAgeConfirmation(release) {
  const age = minimumAge(release.age);
  return age === null || age >= 18;
}

export function adultOnDate(value, now = new Date()) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const birth = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(birth.getTime()) || birth.toISOString().slice(0, 10) !== value || birth.getUTCFullYear() < 1900) return false;
  const years = now.getUTCFullYear() - birth.getUTCFullYear();
  const birthdayPassed = now.getUTCMonth() > birth.getUTCMonth() || now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() >= birth.getUTCDate();
  return years > 18 || years === 18 && birthdayPassed;
}

export function createAgeAccess(secret, { now = Date.now } = {}) {
  const sign = value => createHmac('sha256', secret).update('yoru:adult:v1:').update(value).digest('base64url');
  const issue = () => {
    const expiresAt = now() + LIFETIME;
    const payload = String(expiresAt);
    return { token: `${payload}.${sign(payload)}`, expiresAt };
  };
  function valid(token) {
    if (typeof token !== 'string' || !/^\d{13}\.[A-Za-z0-9_-]{43}$/.test(token)) return false;
    const [payload, signature] = token.split('.');
    const expiry = Number(payload);
    return expiry > now() && expiry <= now() + LIFETIME && timingSafeEqual(Buffer.from(signature), Buffer.from(sign(payload)));
  }
  function require(release, token) {
    if (needsAgeConfirmation(release) && !valid(token)) {
      const error = new SourceError('Подтверди совершеннолетие перед просмотром.', 403);
      error.code = 'AGE_REQUIRED';
      throw error;
    }
  }
  return { issue, valid, require };
}
