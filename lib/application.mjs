import { readFile } from 'node:fs/promises';
import path from 'node:path';

export async function createApplication(publicDirectory) {
  const files = ['connection.js', 'upgrade.js', 'app.js', 'account.js', 'extras.js', 'player.js', 'experience.js'];
  return Buffer.from((await Promise.all(files.map(file => readFile(path.join(publicDirectory, file), 'utf8')))).join('\n;\n'));
}
