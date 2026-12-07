import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { clientAddress } from './public-access.mjs';
import { appendVary, isFrontendRequest } from './frontend-access.mjs';
import { httpsOrigin } from './deployment.mjs';
import { isSecureRequest } from './hosting.mjs';

const scrypt = promisify(scryptCallback);
const PASSWORD_OPTIONS = { N: 65536, r: 8, p: 2, maxmem: 128 * 1024 * 1024 };
const SESSION_AGE = 14 * 24 * 60 * 60_000;
export const SESSION_COOKIE = '__Host-yoru_session';
export const PAGES_SESSION_COOKIE = '__Host-yoru_pages_session';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const safeEqual = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class AccountError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, 64, PASSWORD_OPTIONS);
  return `scrypt$65536$8$2$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password, encoded) {
  const [algorithm, n, r, p, salt, hash] = String(encoded).split('$');
  if (algorithm !== 'scrypt' || n !== '65536' || r !== '8' || p !== '2' || !/^[a-f0-9]{32}$/.test(salt || '') || !/^[a-f0-9]{128}$/.test(hash || '')) return false;
  const derived = await scrypt(password, salt, 64, PASSWORD_OPTIONS);
  return timingSafeEqual(derived, Buffer.from(hash, 'hex'));
}

function passwordValue(value) {
  if (typeof value !== 'string' || [...value].length < 10 || [...value].length > 128 || Buffer.byteLength(value) > 512) throw new AccountError('Пароль должен содержать от 10 до 128 символов.');
  return value;
}

function usernameValue(value) {
  const username = String(value || '').normalize('NFKC').trim();
  if (!/^[\p{L}\p{N}_-]{3,32}$/u.test(username)) throw new AccountError('Логин: от 3 до 32 букв, цифр, дефисов или подчёркиваний.');
  return { username, key: username.toLocaleLowerCase('ru-RU') };
}

const text = (value, length = 250) => typeof value === 'string' ? value.slice(0, length) : '';
const number = (value, max) => Math.max(0, Math.min(max, Number(value) || 0));
const aliasValid = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,299}$/i.test(value);
function imageURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && /^(?:cdn\.anilibria\.top|cdn\.aniliberty\.top|(?:www\.)?anidub\.com|animevost\.org|v\d+\.vost\.pw)$/.test(url.hostname) ? url.href.slice(0, 1500) : '';
  } catch { return ''; }
}

function cleanRelease(item) {
  if (!item || !aliasValid(item.alias) || !text(item.name)) return null;
  return {
    alias: item.alias, id: text(String(item.id || ''), 200), name: text(item.name), english: text(item.english),
    year: number(item.year, 2100), type: text(item.type, 40), genres: Array.isArray(item.genres) ? item.genres.slice(0, 12).map(value => text(value, 70)) : [],
    age: text(item.age, 20), rating: number(item.rating, 10), description: text(item.description, 5000),
    total: number(item.total, 5000), duration: number(item.duration, 1000), ongoing: Boolean(item.ongoing),
    poster: imageURL(item.poster), thumbnail: imageURL(item.thumbnail), provider: text(item.provider, 30), voice: text(item.voice, 60),
  };
}

export function cleanLibrary(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.favorites) || !value.history || typeof value.history !== 'object' || Array.isArray(value.history)) throw new AccountError('Некорректная коллекция.');
  const favorites = [...new Map(value.favorites.slice(0, 500).map(cleanRelease).filter(Boolean).map(item => [item.alias, item])).values()];
  const history = {};
  for (const entry of Object.values(value.history).slice(0, 300)) {
    const release = cleanRelease(entry?.release);
    if (!release) continue;
    history[release.alias] = { release, episode: number(entry.episode, 5000), position: number(entry.position, 86_400), duration: number(entry.duration, 86_400), completed: Boolean(entry.completed), preview: imageURL(entry.preview), updatedAt: number(entry.updatedAt, Date.now() + 60_000) };
  }
  return { favorites, history };
}

export function mergeLibraries(remote, local) {
  const left = cleanLibrary(remote);
  const right = cleanLibrary(local);
  const favorites = [...new Map([...right.favorites, ...left.favorites].map(item => [item.alias, item])).values()].slice(0, 500);
  const history = { ...left.history };
  for (const [alias, entry] of Object.entries(right.history)) if (!history[alias] || entry.updatedAt > history[alias].updatedAt) history[alias] = entry;
  return cleanLibrary({ favorites, history });
}

export async function readJSON(req, maxBytes = 1_000_000) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new AccountError('Ожидается JSON.', 415);
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new AccountError('Слишком большой запрос.', 413);
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw new AccountError('Не удалось прочитать запрос.'); }
}

export async function createAccounts(filename, { frontendOrigin = '', passwordJobs = 2 } = {}) {
  if (frontendOrigin) frontendOrigin = httpsOrigin(frontendOrigin);
  if (!Number.isInteger(passwordJobs) || passwordJobs < 1 || passwordJobs > 2) throw new Error('passwordJobs must be 1 or 2.');
  if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL, username_key TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS session_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS libraries (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, started_at INTEGER NOT NULL, attempts INTEGER NOT NULL);
  `);
  // A missing user still performs the same expensive password check.
  const dummyHash = await hashPassword(randomBytes(32).toString('hex'));
  let hashing = 0;
  async function passwordWork(work) {
    if (hashing >= passwordJobs) throw new AccountError('Сервер занят. Попробуй через несколько секунд.', 503);
    hashing++;
    try { return await work(); } finally { hashing--; }
  }
  function rateLimit(key, limit, period) {
    const now = Date.now();
    const old = db.prepare('SELECT * FROM rate_limits WHERE key=?').get(key);
    if (!old || now - old.started_at >= period) db.prepare('INSERT OR REPLACE INTO rate_limits VALUES (?, ?, 1)').run(key, now);
    else {
      if (old.attempts >= limit) throw new AccountError('Слишком много попыток. Попробуй позже.', 429);
      db.prepare('UPDATE rate_limits SET attempts=attempts+1 WHERE key=?').run(key);
    }
  }
  function session(req) {
    const cookieName = isFrontendRequest(req, frontendOrigin) ? PAGES_SESSION_COOKIE : SESSION_COOKIE;
    const raw = (req.headers.cookie || '').split(';').map(item => item.trim()).find(item => item.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    if (!/^[a-f0-9]{64}$/.test(raw || '')) return null;
    return db.prepare('SELECT s.*, u.username, u.created_at AS joined_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?').get(sha256(raw), Date.now()) || null;
  }
  const publicUser = row => ({ id: row.user_id || row.id, username: row.username, createdAt: row.joined_at || row.created_at });
  function sessionCookie(req, token, maxAge) {
    const external = isFrontendRequest(req, frontendOrigin);
    return `${external ? PAGES_SESSION_COOKIE : SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=${external ? 'None; Partitioned' : 'Strict'}; Max-Age=${maxAge}`;
  }
  function newSession(user, req, res) {
    const token = randomBytes(32).toString('hex');
    const csrf = randomBytes(32).toString('hex');
    const now = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(now);
    db.prepare('DELETE FROM rate_limits WHERE started_at<?').run(now - 24 * 60 * 60_000);
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)').run(sha256(token), user.id, csrf, now + SESSION_AGE, now);
    db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id=? ORDER BY created_at DESC LIMIT 10)').run(user.id, user.id);
    res.setHeader('Set-Cookie', sessionCookie(req, token, SESSION_AGE / 1000));
    return { user: publicUser(user), csrf, ...getLibrary(user.id) };
  }
  function getLibrary(userId) {
    const row = db.prepare('SELECT data, revision FROM libraries WHERE user_id=?').get(userId);
    return { library: row ? JSON.parse(row.data) : { favorites: [], history: {} }, revision: row?.revision || 0 };
  }
  function originCheck(req) {
    if (!isSecureRequest(req)) throw new AccountError('Для входа открой сайт через HTTPS.', 426);
    const frontend = isFrontendRequest(req, frontendOrigin);
    const sameOrigin = req.headers.origin === `https://${req.headers.host}` && req.headers['sec-fetch-site'] !== 'cross-site';
    if ((!frontend && !sameOrigin) || req.headers['x-yoru-request'] !== '1') throw new AccountError('Запрос с другого сайта запрещён.', 403);
  }
  function requireSession(req) {
    const current = session(req);
    if (!current) throw new AccountError('Войди в аккаунт ещё раз.', 401);
    if (!safeEqual(req.headers['x-csrf-token'], current.csrf)) throw new AccountError('Обнови страницу и повтори действие.', 403);
    return current;
  }
  async function handle(req, res, pathname, json) {
    if (!pathname.startsWith('/account/')) return false;
    res.setHeader('Cache-Control', 'no-store');
    appendVary(res, 'Cookie');
    if (pathname === '/account/me' && req.method === 'GET') {
      const current = session(req);
      json(res, 200, current ? { user: publicUser(current), csrf: current.csrf, ...getLibrary(current.user_id) } : { user: null });
      return true;
    }
    if (!['POST', 'PUT'].includes(req.method)) throw new AccountError('Метод не поддерживается.', 405);
    originCheck(req);
    const ip = sha256(clientAddress(req));
    if (pathname === '/account/register' || pathname === '/account/login') {
      rateLimit(`auth:${ip}`, 20, 15 * 60_000);
      const body = await readJSON(req, 4000);
      const { username, key } = usernameValue(body.username);
      const password = passwordValue(body.password);
      rateLimit(`user:${ip}:${sha256(key)}`, 8, 15 * 60_000);
      if (pathname === '/account/register') {
        rateLimit(`register:${ip}`, 5, 60 * 60_000);
        if (db.prepare('SELECT id FROM users WHERE username_key=?').get(key)) throw new AccountError('Этот логин уже занят. Попробуй другой.', 409);
        const passwordHash = await passwordWork(() => hashPassword(password));
        const user = { id: randomUUID(), username, created_at: Date.now() };
        try { db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?)').run(user.id, username, key, passwordHash, user.created_at); }
        catch (error) { if (error.code?.startsWith('ERR_SQLITE')) throw new AccountError('Этот логин уже занят.', 409); throw error; }
        json(res, 201, newSession(user, req, res));
      } else {
        const user = db.prepare('SELECT * FROM users WHERE username_key=?').get(key);
        const valid = await passwordWork(() => verifyPassword(password, user?.password_hash || dummyHash));
        if (!valid || !user) throw new AccountError('Неверный логин или пароль.', 401);
        const previous = session(req);
        if (previous) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(previous.token_hash);
        json(res, 200, newSession(user, req, res));
      }
      return true;
    }
    const current = requireSession(req);
    if (pathname === '/account/logout' && req.method === 'POST') {
      db.prepare('DELETE FROM sessions WHERE token_hash=?').run(current.token_hash);
      res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
      json(res, 200, { ok: true });
    } else if (pathname === '/account/password' && req.method === 'POST') {
      rateLimit(`password:${current.user_id}`, 5, 15 * 60_000);
      const body = await readJSON(req, 4000);
      const oldPassword = passwordValue(body.oldPassword);
      const newPassword = passwordValue(body.password);
      const user = db.prepare('SELECT * FROM users WHERE id=?').get(current.user_id);
      const valid = await passwordWork(() => verifyPassword(oldPassword, user.password_hash));
      if (!valid) throw new AccountError('Текущий пароль не подошёл.', 401);
      const passwordHash = await passwordWork(() => hashPassword(newPassword));
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(passwordHash, user.id);
        db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      json(res, 200, newSession(user, req, res));
    } else if (pathname === '/account/library' && req.method === 'PUT') {
      rateLimit(`library:${current.user_id}`, 120, 60_000);
      const body = await readJSON(req);
      const saved = getLibrary(current.user_id);
      if (!Number.isInteger(body.revision) || body.revision !== saved.revision) {
        json(res, 409, { error: 'Коллекция обновлена в другом окне.', ...saved });
        return true;
      }
      const library = body.merge ? mergeLibraries(saved.library, body.library) : cleanLibrary(body.library);
      const revision = saved.revision + 1;
      db.prepare('INSERT INTO libraries VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data, revision=excluded.revision').run(current.user_id, JSON.stringify(library), revision);
      json(res, 200, { library, revision });
    } else throw new AccountError('Страница аккаунта не найдена.', 404);
    return true;
  }
  return { handle, close: () => db.close() };
}
