import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

export async function createApplication(publicDirectory) {
  const files = ['connection.js', 'upgrade.js', 'app.js', 'account.js', 'extras.js', 'experience.js'];
  const [player, ...scripts] = await Promise.all(['player.js', ...files].map(file => readFile(path.join(publicDirectory, file), 'utf8')));
  const version = createHash('sha256').update(player).digest('hex').slice(0, 16);
  return Buffer.from([`'use strict';\nconst PLAYER_SCRIPT_URL = '/player.js?v=${version}';`, ...scripts].join('\n;\n'));
}
