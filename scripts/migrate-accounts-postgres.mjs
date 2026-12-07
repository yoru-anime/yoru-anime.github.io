import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { createAccountDatabase } from '../lib/account-database.mjs';

const source = process.argv[2];
if (!source || !process.env.YORU_DATABASE_URL) throw new Error('Usage: YORU_DATABASE_URL=... node scripts/migrate-accounts-postgres.mjs /private/accounts-backup.sqlite');
const sqlite = new DatabaseSync(path.resolve(source), { readOnly: true });
const remote = await createAccountDatabase(null, { databaseUrl: process.env.YORU_DATABASE_URL });
try {
  const tables = { users: ['id', 'username', 'username_key', 'password_hash', 'created_at'], sessions: ['token_hash', 'user_id', 'csrf', 'expires_at', 'created_at'], libraries: ['user_id', 'data', 'revision'] };
  const counts = {};
  await remote.transaction(async transaction => {
    for (const [table, columns] of Object.entries(tables)) {
      const rows = sqlite.prepare(`SELECT ${columns.join(',')} FROM ${table}`).all();
      for (const row of rows) {
        await transaction.query(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(',')}) ON CONFLICT (${columns[0]}) DO NOTHING`, ...columns.map(column => row[column]));
        const [saved] = await transaction.query(`SELECT ${columns.join(',')} FROM ${table} WHERE ${columns[0]}=$1`, row[columns[0]]);
        assert.ok(saved, 'An account row was not copied.');
        for (const column of columns) assert.equal(String(saved[column]), String(row[column]), `Migration would overwrite different ${table} data; transaction cancelled.`);
      }
      counts[table] = rows.length;
    }
  });
  console.log(JSON.stringify({ migrated: true, verifiedWithoutOverwriting: true, counts }));
} finally { sqlite.close(); await remote.close(); }
