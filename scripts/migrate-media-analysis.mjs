import { createAccountDatabase } from '../lib/account-database.mjs';

if (!process.env.YORU_DATABASE_URL) throw new Error('Set YORU_DATABASE_URL to a database migration role.');
const database = await createAccountDatabase(null, { databaseUrl: process.env.YORU_DATABASE_URL, initialize: false });
try {
  await database.query(`CREATE TABLE IF NOT EXISTS media_analysis (key TEXT PRIMARY KEY, alias TEXT NOT NULL, provider TEXT NOT NULL, episode TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, requested_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, lease TEXT NOT NULL, lease_until BIGINT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS yoru_analysis_queue ON media_analysis(state, requested_at);
    REVOKE ALL ON media_analysis FROM PUBLIC, anon, authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON media_analysis TO yoru_runtime;`);
  // Production keeps the runtime role separate from schema administration.
  await database.query('SELECT key FROM media_analysis LIMIT 1');
  console.log('Media analysis table created; restricted runtime access granted.');
} finally { await database.close(); }
