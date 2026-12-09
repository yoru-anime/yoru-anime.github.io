import { getCatalog, mapLimit, SourceError } from './source.mjs';
import { getVoiceOptions, VOICES } from './voices.mjs';

export async function getCatalogVoices(params, { catalog = getCatalog, lookup = getVoiceOptions } = {}) {
  const aliases = params.getAll('alias');
  const provider = params.get('provider');
  if (!['dreamcast', 'anidub'].includes(provider)) throw new SourceError('Неизвестная студия озвучки.', 400);
  if (!aliases.length || aliases.length > 4 || new Set(aliases).size !== aliases.length || aliases.some(alias => !/^[a-z0-9][a-z0-9-]{0,179}$/i.test(alias))) {
    throw new SourceError('Некорректный список аниме для проверки озвучек.', 400);
  }
  const result = await catalog({ search: params.get('search') || '', genre: params.get('genre') || '', year: params.get('year') || '', sort: params.get('sort') || 'FRESH_AT_DESC', page: params.get('page') || '1' });
  const itemsByAlias = new Map(result.items.map(item => [item.alias, item]));
  const unavailable = reason => ({ voices: [], unavailable: [{ provider, voice: VOICES[provider], reason }] });
  const items = await mapLimit(aliases, 4, async alias => {
    // Only use identity read from this catalog page. Client-supplied titles and
    // discovery results never authorize media or bypass release restrictions.
    const item = itemsByAlias.get(alias);
    if (!item) return { alias, ...unavailable('not-found') };
    try { return { alias, ...await lookup({ ...item, episodes: [] }, provider) }; }
    catch { return { alias, ...unavailable('unreachable') }; }
  });
  return { items };
}
