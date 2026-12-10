import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { createAccountDatabase } from './account-database.mjs';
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
    return url.protocol === 'https:' && /^(?:cdn\.anilibria\.top|cdn\.aniliberty\.top|cache\.dreamerscast\.com|(?:www\.)?anidub\.com|animevost\.org|v\d+\.vost\.pw)$/.test(url.hostname) ? url.href.slice(0, 1500) : '';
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
  const contentLength = req.headers['content-length'];
  if (contentLength !== undefined) {
    const declared = String(contentLength);
    if (!/^\d+$/.test(declared)) throw new AccountError('Некорректная длина запроса.');
    if (BigInt(declared) > BigInt(maxBytes)) throw new AccountError('Слишком большой запрос.', 413);
  }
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

export async function createAccounts(filename, { frontendOrigin = '', passwordJobs = 2, databaseUrl = '', initializeDatabase = true, passwordHasher = hashPassword, passwordVerifier = verifyPassword } = {}) {
  if (frontendOrigin) frontendOrigin = httpsOrigin(frontendOrigin);
  if (!Number.isInteger(passwordJobs) || passwordJobs < 1 || passwordJobs > 2) throw new Error('passwordJobs must be 1 or 2.');
  const db = await createAccountDatabase(filename, { databaseUrl, initialize: initializeDatabase });
  // A missing user still performs the same expensive password check.
  const dummyHash = await passwordHasher(randomBytes(32).toString('hex'));
  let hashing = 0;
  let rateLimitCleanupAt = 0;
  async function passwordWork(work) {
    if (hashing >= passwordJobs) throw new AccountError('Сервер занят. Попробуй через несколько секунд.', 503);
    hashing++;
    try { return await work(); } finally { hashing--; }
  }
  async function rateLimit(key, limit, period) {
    const now = Date.now();
    if (now >= rateLimitCleanupAt) {
      rateLimitCleanupAt = now + 10 * 60_000;
      try { await db.query('DELETE FROM rate_limits WHERE started_at<$1', now - 24 * 60 * 60_000); }
      catch (error) { rateLimitCleanupAt = now; throw error; }
    }
    const [row] = await db.query(`INSERT INTO rate_limits VALUES ($1, $2, 1) ON CONFLICT(key) DO UPDATE SET
      started_at=CASE WHEN rate_limits.started_at<=$3 THEN $2 ELSE rate_limits.started_at END,
      attempts=CASE WHEN rate_limits.started_at<=$3 THEN 1 ELSE rate_limits.attempts+1 END RETURNING attempts, started_at`, key, now, now - period);
    if (row.attempts > limit) {
      const error = new AccountError('Слишком много попыток. Попробуй позже.', 429);
      error.retryAfter = Math.max(1, Math.ceil((row.started_at + period - now) / 1000));
      throw error;
    }
  }
  async function limitPublicData(req, { voices = false, catalogVoices = false } = {}) {
    const ip = sha256(clientAddress(req));
    await rateLimit(`data:${ip}`, 120, 60_000);
    if (voices) await rateLimit(`voices:${ip}`, 30, 60_000);
    if (catalogVoices) await rateLimit(`catalog-voices:${ip}`, 30, 60_000);
  }
  async function session(req) {
    const cookieName = isFrontendRequest(req, frontendOrigin) ? PAGES_SESSION_COOKIE : SESSION_COOKIE;
    const raw = (req.headers.cookie || '').split(';').map(item => item.trim()).find(item => item.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    if (!/^[a-f0-9]{64}$/.test(raw || '')) return null;
    return (await db.query('SELECT s.*, u.username, u.created_at AS joined_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>$2', sha256(raw), Date.now()))[0] || null;
  }
  const publicUser = row => ({ id: row.user_id || row.id, username: row.username, createdAt: row.joined_at || row.created_at });
  function sessionCookie(req, token, maxAge) {
    const external = isFrontendRequest(req, frontendOrigin);
    return `${external ? PAGES_SESSION_COOKIE : SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=${external ? 'None; Partitioned' : 'Strict'}; Max-Age=${maxAge}`;
  }
  async function issueSession(user, req, res, { expectedPasswordHash, replacementPasswordHash, previousTokenHash } = {}) {
    const token = randomBytes(32).toString('hex');
    const csrf = randomBytes(32).toString('hex');
    const now = Date.now();
    const statements = [
      ['DELETE FROM sessions WHERE expires_at<=$1', [now]],
      ['DELETE FROM rate_limits WHERE started_at<$1', [now - 24 * 60 * 60_000]],
      ['INSERT INTO sessions VALUES ($1, $2, $3, $4, $5)', [sha256(token), user.id, csrf, now + SESSION_AGE, now]],
      ['DELETE FROM sessions WHERE user_id=$1 AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10)', [user.id]],
    ];
    const staleLogin = () => new AccountError('Неверный логин или пароль.', 401);
    const stalePasswordChange = () => new AccountError('Текущий пароль не подошёл.', 401);
    if (databaseUrl) {
      await db.transaction(async transaction => {
        if (replacementPasswordHash !== undefined) {
          const changed = await transaction.query('UPDATE users SET password_hash=$1 WHERE id=$2 AND password_hash=$3 RETURNING id', replacementPasswordHash, user.id, expectedPasswordHash);
          if (!changed.length) throw stalePasswordChange();
          await transaction.query('DELETE FROM sessions WHERE user_id=$1', user.id);
        } else if (expectedPasswordHash !== undefined) {
          const [current] = await transaction.query('SELECT password_hash FROM users WHERE id=$1 FOR UPDATE', user.id);
          if (!current || !safeEqual(current.password_hash, expectedPasswordHash)) throw staleLogin();
        }
        if (previousTokenHash) await transaction.query('DELETE FROM sessions WHERE token_hash=$1', previousTokenHash);
        for (const [sql, values] of statements) await transaction.query(sql, ...values);
      });
    } else {
      db.transaction(transaction => {
        if (replacementPasswordHash !== undefined) {
          const changed = transaction.query('UPDATE users SET password_hash=$1 WHERE id=$2 AND password_hash=$3 RETURNING id', replacementPasswordHash, user.id, expectedPasswordHash);
          if (!changed.length) throw stalePasswordChange();
          transaction.query('DELETE FROM sessions WHERE user_id=$1', user.id);
        } else if (expectedPasswordHash !== undefined) {
          const [current] = transaction.query('SELECT password_hash FROM users WHERE id=$1', user.id);
          if (!current || !safeEqual(current.password_hash, expectedPasswordHash)) throw staleLogin();
        }
        if (previousTokenHash) transaction.query('DELETE FROM sessions WHERE token_hash=$1', previousTokenHash);
        for (const [sql, values] of statements) transaction.query(sql, ...values);
      });
    }
    res.setHeader('Set-Cookie', sessionCookie(req, token, SESSION_AGE / 1000));
    return { user: publicUser(user), csrf, ...await getLibrary(user.id) };
  }
  async function getLibrary(userId) {
    const [row] = await db.query('SELECT data, revision FROM libraries WHERE user_id=$1', userId);
    return { library: row ? JSON.parse(row.data) : { favorites: [], history: {} }, revision: row?.revision || 0 };
  }
  function originCheck(req) {
    if (!isSecureRequest(req)) throw new AccountError('Для входа открой сайт через HTTPS.', 426);
    const frontend = isFrontendRequest(req, frontendOrigin);
    const sameOrigin = req.headers.origin === `https://${req.headers.host}` && req.headers['sec-fetch-site'] !== 'cross-site';
    if ((!frontend && !sameOrigin) || req.headers['x-yoru-request'] !== '1') throw new AccountError('Запрос с другого сайта запрещён.', 403);
  }
  async function requireSession(req) {
    const current = await session(req);
    if (!current) throw new AccountError('Войди в аккаунт ещё раз.', 401);
    if (!safeEqual(req.headers['x-csrf-token'], current.csrf)) throw new AccountError('Обнови страницу и повтори действие.', 403);
    return current;
  }
  async function handle(req, res, pathname, json) {
    if (!pathname.startsWith('/account/')) return false;
    res.setHeader('Cache-Control', 'no-store');
    appendVary(res, 'Cookie');
    if (pathname === '/account/me' && req.method === 'GET') {
      const ip = sha256(clientAddress(req));
      await rateLimit(`account-me:${ip}`, 120, 60_000);
      const current = await session(req);
      json(res, 200, current ? { user: publicUser(current), csrf: current.csrf, ...await getLibrary(current.user_id) } : { user: null });
      return true;
    }
    if (!['POST', 'PUT'].includes(req.method)) throw new AccountError('Метод не поддерживается.', 405);
    originCheck(req);
    const ip = sha256(clientAddress(req));
    if (pathname === '/account/register' || pathname === '/account/login') {
      await rateLimit(`auth:${ip}`, 20, 15 * 60_000);
      const body = await readJSON(req, 4000);
      const { username, key } = usernameValue(body.username);
      const password = passwordValue(body.password);
      await rateLimit(`user:${ip}:${sha256(key)}`, 8, 15 * 60_000);
      if (pathname === '/account/register') {
        await rateLimit(`register:${ip}`, 5, 60 * 60_000);
        if ((await db.query('SELECT id FROM users WHERE username_key=$1', key))[0]) throw new AccountError('Этот логин уже занят. Попробуй другой.', 409);
        const passwordHash = await passwordWork(() => passwordHasher(password));
        const user = { id: randomUUID(), username, created_at: Date.now() };
        try { await db.query('INSERT INTO users VALUES ($1, $2, $3, $4, $5)', user.id, username, key, passwordHash, user.created_at); }
        catch (error) { if (error.code === '23505' || error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE' || error.errcode === 2067) throw new AccountError('Этот логин уже занят.', 409); throw error; }
        json(res, 201, await issueSession(user, req, res));
      } else {
        const [user] = await db.query('SELECT * FROM users WHERE username_key=$1', key);
        const valid = await passwordWork(() => passwordVerifier(password, user?.password_hash || dummyHash));
        if (!valid || !user) throw new AccountError('Неверный логин или пароль.', 401);
        const previous = await session(req);
        json(res, 200, await issueSession(user, req, res, { expectedPasswordHash: user.password_hash, previousTokenHash: previous?.token_hash }));
      }
      return true;
    }
    const current = await requireSession(req);
    if (pathname === '/account/logout' && req.method === 'POST') {
      await db.query('DELETE FROM sessions WHERE token_hash=$1', current.token_hash);
      res.setHeader('Set-Cookie', sessionCookie(req, '', 0));
      json(res, 200, { ok: true });
    } else if (pathname === '/account/password' && req.method === 'POST') {
      await rateLimit(`password:${current.user_id}`, 5, 15 * 60_000);
      const body = await readJSON(req, 4000);
      const oldPassword = passwordValue(body.oldPassword);
      const newPassword = passwordValue(body.password);
      const [user] = await db.query('SELECT * FROM users WHERE id=$1', current.user_id);
      const valid = await passwordWork(() => passwordVerifier(oldPassword, user.password_hash));
      if (!valid) throw new AccountError('Текущий пароль не подошёл.', 401);
      const passwordHash = await passwordWork(() => passwordHasher(newPassword));
      // Compare-and-update the verified old hash, revoke old sessions and issue
      // the replacement session atomically. Only one concurrent change can win.
      json(res, 200, await issueSession(user, req, res, { expectedPasswordHash: user.password_hash, replacementPasswordHash: passwordHash }));
    } else if (pathname === '/account/library' && req.method === 'PUT') {
      await rateLimit(`library:${current.user_id}`, 120, 60_000);
      const body = await readJSON(req);
      const saved = await getLibrary(current.user_id);
      if (!Number.isInteger(body.revision) || body.revision !== saved.revision) {
        json(res, 409, { error: 'Коллекция обновлена в другом окне.', ...saved });
        return true;
      }
      const library = body.merge ? mergeLibraries(saved.library, body.library) : cleanLibrary(body.library);
      const revision = saved.revision + 1;
      const updated = await db.query('INSERT INTO libraries VALUES ($1, $2, $3) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data, revision=excluded.revision WHERE libraries.revision=$4 RETURNING revision', current.user_id, JSON.stringify(library), revision, saved.revision);
      if (!updated.length) {
        json(res, 409, { error: 'Коллекция обновлена в другом окне.', ...await getLibrary(current.user_id) });
        return true;
      }
      json(res, 200, { library, revision });
    } else throw new AccountError('Страница аккаунта не найдена.', 404);
    return true;
  }
  return { handle, limitPublicData, close: () => db.close() };
}
