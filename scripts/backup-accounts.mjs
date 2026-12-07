import { DatabaseSync, backup } from 'node:sqlite';
import { mkdir, open } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from '../lib/source.mjs';

const source = path.join(process.env.YORU_DATA_DIR || path.join(ROOT, 'private'), 'accounts.sqlite');
const destination = process.argv[2];
if (!destination) throw new Error('Usage: node scripts/backup-accounts.mjs /private/path/accounts-backup.sqlite');
const output = path.resolve(destination);
if (output === path.resolve(source)) throw new Error('The backup must be a separate file.');
await mkdir(path.dirname(output), { recursive: true, mode: 0o700 });
const database = new DatabaseSync(source, { readOnly: true });
try {
  const file = await open(output, 'wx', 0o600);
  await file.close();
  await backup(database, output);
  console.log('Account database backup completed. Keep this file private.');
} finally { database.close(); }
