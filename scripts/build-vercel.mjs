import { mkdir } from 'node:fs/promises';

if (process.env.VERCEL === '1') {
  const { createAccountDatabase } = await import('../lib/account-database.mjs');
  if (!process.env.YORU_DATABASE_URL) throw new Error('The production database must be configured before deployment.');
  const database = await createAccountDatabase(null, { databaseUrl: process.env.YORU_DATABASE_URL, initialize: false });
  try {
    for (let i = 0; i < 12; i++) await database.query('SELECT $1::integer AS connection_check', i);
    await database.transaction(async transaction => {
      await transaction.query('SELECT COUNT(*) FROM users');
      await transaction.query('SELECT COUNT(*) FROM libraries');
    });
    console.log('Verified production database TLS, repeated queries and transactions.');
  } finally { await database.close(); }
}

// The API entry serves only explicit public assets. An empty static directory
// prevents Vercel from publishing source files or the raw HTML template.
await mkdir(new URL('../dist/vercel-public/', import.meta.url), { recursive: true });
