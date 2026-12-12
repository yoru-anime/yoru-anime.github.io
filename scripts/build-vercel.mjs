import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

if (process.env.VERCEL === '1') {
  const { createAccountDatabase } = await import('../lib/account-database.mjs');
  if (!process.env.YORU_DATABASE_URL) throw new Error('The production database must be configured before deployment.');
  const database = await createAccountDatabase(null, { databaseUrl: process.env.YORU_DATABASE_URL, initialize: false });
  try {
    for (let i = 0; i < 12; i++) await database.query('SELECT $1::integer AS connection_check', i);
    await database.transaction(async transaction => {
      await transaction.query('SELECT COUNT(*) FROM users');
      await transaction.query('SELECT COUNT(*) FROM libraries');
      await transaction.query('SELECT key FROM media_analysis LIMIT 1');
    });
    console.log('Verified production database TLS, repeated queries and transactions.');
  } finally { await database.close(); }
  execFileSync(process.execPath, ['--test', 'tests/postgres.test.mjs'], {
    stdio: 'inherit',
    env: { ...process.env, YORU_TEST_POSTGRES_URL: process.env.YORU_DATABASE_URL },
  });
}

// Vercel requires a nonempty static directory. Publish only a crawler policy;
// the API entry serves the application without exposing its raw HTML template.
await mkdir(new URL('../dist/vercel-public/', import.meta.url), { recursive: true });
await writeFile(new URL('../dist/vercel-public/robots.txt', import.meta.url), 'User-agent: *\nDisallow: /\n');
