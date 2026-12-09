import test from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceContext } from '../lib/voice-context.mjs';

test('voice context carries verified release identity between independent server instances', () => {
  let time = 1_800_000_000_000;
  const first = createVoiceContext('shared-test-secret', { now: () => time });
  const second = createVoiceContext('shared-test-secret', { now: () => time });
  const release = { alias: 'fixture-season-2', name: 'Сезон 2', english: 'Fixture Season 2', year: 2026, animeId: 123, episodes: [{ sources: { 720: 'private-media-link' } }] };
  const issued = first.issue(release);
  const verified = second.read(issued.voiceContext, release.alias);
  assert.equal(verified.english, release.english);
  assert.equal(verified.year, 2026);
  assert.equal(verified.animeId, 123);
  assert.equal(verified.restriction, false);
  assert.equal(verified.episodes, undefined);
  assert.equal(issued.voiceContextExpiresAt, time + 60 * 60_000);
  assert.equal(second.read(undefined, release.alias), null);
  assert.equal(second.read(first.issue({ ...release, restriction: { reason: 'restricted' } }).voiceContext, release.alias).restriction, true);
  time = issued.voiceContextExpiresAt;
  assert.throws(() => second.read(issued.voiceContext, release.alias), error => error.status === 409);
});

test('voice context rejects changed identity, forged restrictions, different aliases and different signing keys', () => {
  const contexts = createVoiceContext('test-secret');
  const release = { alias: 'fixture', name: 'Fixture', english: 'Fixture', year: 2026, restriction: true };
  const { voiceContext } = contexts.issue(release);
  const [payload, signature] = voiceContext.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), restriction: false, year: 2020 })).toString('base64url') + '.' + signature;
  for (const token of [forged, voiceContext + 'x', '', 'a'.repeat(6001)]) assert.throws(() => contexts.read(token, release.alias), error => error.status === 400);
  assert.throws(() => contexts.read(voiceContext, 'another-season'), error => error.status === 400);
  assert.throws(() => createVoiceContext('another-secret').read(voiceContext, release.alias), error => error.status === 400);
});
