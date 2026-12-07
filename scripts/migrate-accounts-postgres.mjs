import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { createAccountDatabase } from '../lib/account-database.mjs';

const source = process.argv[2];
if (!source || !process.env.YORU_DATABASE_URL) throw new Error('Usage: YORU_DATABASE_URL=... node scripts/migrate-accounts-postgres.mjs /private/accounts-backup.sqlite');
const sqlite = new DatabaseSync(path.resolve(source), { readOnly: true });
const remote = await createAccountDatabase(null, { databaseUrl: process.env.YORU_DATABASE_URL, initialize: false });
try {
  const tables = { users: ['id', 'username', 'username_key', 'password_hash', 'created_at'], sessions: ['token_hash', 'user_id', 'csrf', 'expires_at', 'created_at'], libraries: ['user_id', 'data', 'revision'] };
  const sourceRows = Object.fromEntries(Object.entries(tables).map(([table, columns]) => [table, sqlite.prepare(`SELECT ${columns.join(',')} FROM ${table}`).all()]));
  const counts = {};
  await remote.transaction(async transaction => {
    // One parameterized statement copies related records together. Verification
    // stays in the same transaction so a conflicting row cancels the import.
    const savedRows = await transaction.query(`
      WITH incoming_u AS (SELECT * FROM jsonb_to_recordset($1::jsonb->'users') AS r(id text, username text, username_key text, password_hash text, created_at bigint)),
      incoming_s AS (SELECT * FROM jsonb_to_recordset($1::jsonb->'sessions') AS r(token_hash text, user_id text, csrf text, expires_at bigint, created_at bigint)),
      incoming_l AS (SELECT * FROM jsonb_to_recordset($1::jsonb->'libraries') AS r(user_id text, data text, revision integer)),
      inserted_u AS (INSERT INTO users SELECT * FROM incoming_u ON CONFLICT(id) DO NOTHING RETURNING *),
      inserted_s AS (INSERT INTO sessions SELECT * FROM incoming_s WHERE (SELECT COUNT(*) FROM inserted_u)>=0 ON CONFLICT(token_hash) DO NOTHING RETURNING *),
      inserted_l AS (INSERT INTO libraries SELECT * FROM incoming_l WHERE (SELECT COUNT(*) FROM inserted_u)>=0 ON CONFLICT(user_id) DO NOTHING RETURNING *)
      SELECT 'u' AS kind,to_jsonb(r) AS saved FROM (SELECT * FROM users WHERE id IN (SELECT id FROM incoming_u) UNION ALL SELECT * FROM inserted_u) r
      UNION ALL SELECT 's',to_jsonb(r) FROM (SELECT * FROM sessions WHERE token_hash IN (SELECT token_hash FROM incoming_s) UNION ALL SELECT * FROM inserted_s) r
      UNION ALL SELECT 'l',to_jsonb(r) FROM (SELECT * FROM libraries WHERE user_id IN (SELECT user_id FROM incoming_l) UNION ALL SELECT * FROM inserted_l) r`, JSON.stringify(sourceRows));
    const kinds = { users: 'u', sessions: 's', libraries: 'l' };
    for (const [table, columns] of Object.entries(tables)) {
      const rows = sourceRows[table];
      for (const row of rows) {
        const saved = savedRows.find(item => item.kind === kinds[table] && item.saved[columns[0]] === row[columns[0]])?.saved;
        assert.ok(saved, 'An account row was not copied.');
        for (const column of columns) assert.equal(String(saved[column]), String(row[column]), `Migration would overwrite different ${table} data; transaction cancelled.`);
      }
      counts[table] = rows.length;
    }
  });
  console.log(JSON.stringify({ migrated: true, verifiedWithoutOverwriting: true, counts }));
} finally { sqlite.close(); await remote.close(); }
