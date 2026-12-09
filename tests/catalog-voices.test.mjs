import test from 'node:test';
import assert from 'node:assert/strict';
import { getCatalogVoices } from '../lib/catalog-voices.mjs';

test('catalog studio checks use canonical identity and keep other seasons and client titles out', async () => {
  const release = { alias: 'fixture-season-2', name: 'Сезон 2', english: 'Fixture Season 2', year: 2026, animeId: 42, restriction: true };
  const checked = [];
  const params = new URLSearchParams({ alias: release.alias, provider: 'dreamcast', search: 'Сезон 2', year: '2026', page: '2', english: 'Forged Title', restriction: 'false' });
  params.append('alias', 'another-season');
  const result = await getCatalogVoices(params, {
    catalog: async options => { assert.equal(options.search, 'Сезон 2'); assert.equal(options.year, '2026'); assert.equal(options.page, '2'); return { items: [release] }; },
    lookup: async (item, provider) => { checked.push(item); assert.equal(provider, 'dreamcast'); assert.deepEqual(item, { ...release, episodes: [] }); return { voices: [], unavailable: [{ provider, reason: 'restricted' }] }; },
  });
  assert.equal(checked.length, 1);
  assert.equal(result.items[0].unavailable[0].reason, 'restricted');
  assert.equal(result.items[1].unavailable[0].reason, 'not-found');
  assert.equal(result.items[0].voiceContext, undefined);
});

test('catalog checks bound fanout and keep unavailable sources distinct from missing matches', async () => {
  for (const query of ['provider=unknown&alias=valid', 'provider=anilibria&alias=valid', 'provider=dreamcast', 'provider=dreamcast&alias=../private', 'provider=dreamcast&alias=one&alias=one', 'provider=dreamcast&alias=a&alias=b&alias=c&alias=d&alias=e']) {
    await assert.rejects(getCatalogVoices(new URLSearchParams(query), { catalog: async () => { throw new Error('Must reject before upstream access'); } }), error => error.status === 400);
  }
  const result = await getCatalogVoices(new URLSearchParams('provider=anidub&alias=one&alias=two'), {
    catalog: async () => ({ items: [{ alias: 'one' }, { alias: 'two' }] }),
    lookup: async item => { if (item.alias === 'one') throw new Error('Temporary outage'); return { voices: [{ provider: 'anidub', episodes: [1, 2] }], unavailable: [] }; },
  });
  assert.equal(result.items[0].unavailable[0].reason, 'unreachable');
  assert.deepEqual(result.items[1].voices[0].episodes, [1, 2]);
});
