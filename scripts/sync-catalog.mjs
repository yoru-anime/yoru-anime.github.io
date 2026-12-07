import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, getCatalog, getRelease, mapLimit } from '../lib/source.mjs';

// Fixed release slugs keep the selection accurate even when the source uses fuzzy search.
const aliases = [
  'sousou-no-frieren', 'ore-dake-level-up-na-ken', 'jujutsu-kaisen',
  'kimetsu-no-yaiba', 'violet-evergarden', 'cyberpunk-edgerunners',
  'bocchi-the-rock', 'steinsgate', 'dungeon-meshi', 'one-punch-man',
  'yozakura-san-chi-no-daisakusen', 'ijiranaide-nagatoro-san',
  'mob-psycho-100', 'vinland-saga', 'gotoubun-no-hanayome', 'go-toubun-no-hanayome-2',
];

console.log('Читаю публичные страницы каталога AniLibria…');
const latest = await getCatalog();
const popular = (await mapLimit(aliases, 3, async alias => {
  try {
    const release = await getRelease(alias);
    if (!release.episodes.some(episode => Object.keys(episode.sources).length) || release.restriction) return null;
    console.log(`  ${release.name} — ${release.episodes.length} серий`);
    const { episodes, restriction, members, stale, ...summary } = release;
    return summary;
  } catch (error) { console.log(`  ${alias}: ${error.message}`); return null; }
})).filter(Boolean);

const unique = [...new Map(popular.map(item => [item.alias, item])).values()];
if (unique.length < 4) throw new Error('Недостаточно доступных релизов для начального каталога.');
await mkdir(path.join(ROOT, 'data'), { recursive: true });
await writeFile(path.join(ROOT, 'data', 'home.json'), JSON.stringify({
  featured: unique.find(item => item.alias === 'sousou-no-frieren')?.alias || unique[0].alias,
  popular: unique,
  latest: latest.items,
  total: latest.total,
  references: latest.references,
  updatedAt: new Date().toISOString(),
  source: 'AniLibria / AniLiberty',
}, null, 2), 'utf8');
console.log(`Готово: ${unique.length} избранных релизов, ${latest.total} в каталоге.`);
