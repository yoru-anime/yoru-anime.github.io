import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const schema = integer => `
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL, username_key TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at ${integer} NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, csrf TEXT NOT NULL, expires_at ${integer} NOT NULL, created_at ${integer} NOT NULL);
  CREATE INDEX IF NOT EXISTS yoru_session_user ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS libraries (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, started_at ${integer} NOT NULL, attempts INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS media_analysis (key TEXT PRIMARY KEY, alias TEXT NOT NULL, provider TEXT NOT NULL, episode TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, requested_at ${integer} NOT NULL, updated_at ${integer} NOT NULL, lease TEXT NOT NULL, lease_until ${integer} NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS yoru_analysis_queue ON media_analysis(state, requested_at);
`;

export async function createAccountDatabase(filename, { databaseUrl = '', initialize = true } = {}) {
  if (databaseUrl) {
    const url = new URL(databaseUrl);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('YORU_DATABASE_URL must be a PostgreSQL connection URL.');
    // Do not allow URL options to weaken TLS or change the private schema search path.
    url.search = '';
    const { default: pg } = await import('pg');
    const ca = url.hostname.endsWith('.pooler.supabase.com') || url.hostname.endsWith('.supabase.co') ? await readFile(new URL('../deploy/supabase-ca.crt', import.meta.url), 'utf8') : undefined;
    const pool = new pg.Pool({ connectionString: url.href, ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) }, max: 2, idleTimeoutMillis: 10000, connectionTimeoutMillis: 15000, query_timeout: 15000 });
    pool.on('error', () => console.error('Account database connection interrupted.'));
    const qualify = sql => sql.replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|(?<![.\w])\b(?:users|sessions|libraries|rate_limits|media_analysis)\b/g, token => /^["']/.test(token) ? token : `yoru.${token}`);
    const query = async (sql, ...values) => {
      const result = await pool.query(qualify(sql), values);
      const { rows } = Array.isArray(result) ? result.at(-1) : result;
      // PostgreSQL returns bigint timestamps as strings to avoid precision loss.
      return rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, /^(?:created_at|expires_at|started_at|joined_at)$/.test(key) ? Number(value) : value])));
    };
    const database = {
      query,
      async transaction(work) {
        const client = await pool.connect();
        // pg emits a client error as well as rejecting a query if a checked-out
        // connection is reset. Keep that event handled until it is released.
        const connectionError = () => {};
        client.on('error', connectionError);
        let failed;
        try {
          await client.query('BEGIN');
          const result = await work({ query: async (sql, ...values) => (await client.query(qualify(sql), values)).rows });
          await client.query('COMMIT');
          return result;
        } catch (error) { failed = error; try { await client.query('ROLLBACK'); } catch { /* preserve the original error */ } throw error; }
        finally { client.release(failed); client.removeListener('error', connectionError); }
      },
      close: () => pool.end(),
    };
    try {
      if (initialize) {
        // Supabase exposes the public schema through its Data API. Accounts live
        // in a separate schema and cannot be read by anonymous browser clients.
        await database.transaction(async transaction => {
          await transaction.query('CREATE SCHEMA IF NOT EXISTS yoru');
          await transaction.query('REVOKE ALL ON SCHEMA yoru FROM PUBLIC, anon, authenticated');
          for (const statement of schema('BIGINT').split(';').map(value => value.trim()).filter(Boolean)) await transaction.query(statement);
          await transaction.query('REVOKE ALL ON ALL TABLES IN SCHEMA yoru FROM PUBLIC, anon, authenticated');
        });
      } else await query('SELECT 1 FROM users LIMIT 1');
      return database;
    } catch (error) { await pool.end(); throw error; }
  }

  if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; ${schema('INTEGER')}`);
  const query = (sql, ...values) => {
    const arguments_ = [];
    const prepared = sql.replace(/\$(\d+)/g, (_, index) => { arguments_.push(values[Number(index) - 1]); return '?'; });
    return db.prepare(prepared).all(...arguments_);
  };
  return {
    query,
    // SQLite work inside a transaction is synchronous; callers must not await
    // between statements, so another request cannot enter the same transaction.
    transaction(work) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = work({ query });
        if (result?.then) throw new Error('SQLite transactions require synchronous work.');
        db.exec('COMMIT');
        return result;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    close: () => db.close(),
  };
}
