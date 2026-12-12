import { createHmac, timingSafeEqual } from 'node:crypto';
import { SourceError } from './source.mjs';

const LIFETIME = 60 * 60_000;

// A release already verified by the catalog can be used by another serverless
// instance without repeating discovery. No media URL comes from the client.
export function createVoiceContext(secret, { now = Date.now } = {}) {
  const sign = payload => createHmac('sha256', secret).update('yoru:voice-context:v2:').update(payload).digest('base64url');
  function issue(release) {
    const expiresAt = now() + LIFETIME;
    const data = { alias: release.alias, name: release.name, english: release.english, year: release.year, animeId: release.animeId, provider: release.provider, type: release.type, season: release.season, age: release.age || '', restriction: Boolean(release.restriction), expiresAt };
    const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
    return { voiceContext: `${payload}.${sign(payload)}`, voiceContextExpiresAt: expiresAt };
  }
  function read(token, alias) {
    if (token === null || token === undefined) return null;
    const invalid = () => new SourceError('Не удалось проверить данные аниме. Обнови страницу.', 400);
    if (typeof token !== 'string' || token.length > 6000 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) throw invalid();
    const [payload, signature] = token.split('.');
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(sign(payload)))) throw invalid();
    let data;
    try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw invalid(); }
    if (!data || data.alias !== alias || !Number.isSafeInteger(data.expiresAt) || data.expiresAt > now() + LIFETIME) throw invalid();
    if (data.expiresAt <= now()) throw new SourceError('Данные аниме устарели. Обновляем список серий.', 409);
    return data;
  }
  return { issue, read };
}
