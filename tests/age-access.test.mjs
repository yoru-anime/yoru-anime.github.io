import test from 'node:test';
import assert from 'node:assert/strict';
import { minimumAge, needsAgeConfirmation, adultOnDate, createAgeAccess } from '../lib/age-access.mjs';
import { createMediaRelay } from '../lib/media.mjs';

test('adult confirmation validates actual birth dates and the eighteenth birthday', () => {
  const today = new Date('2026-12-13T12:00:00Z');
  assert.equal(adultOnDate('2008-12-13', today), true);
  assert.equal(adultOnDate('2008-12-14', today), false);
  for (const date of ['2026-02-30', '2008-02-30', '1899-01-01', '2008-13-01', '2027-01-01', 'invalid', null]) assert.equal(adultOnDate(date, today), false);
  assert.equal(minimumAge('18+'), 18);
  assert.equal(minimumAge('R+'), 18);
  assert.equal(needsAgeConfirmation({ age: '' }), true);
  assert.equal(needsAgeConfirmation({ age: '16+' }), false);
});

test('signed confirmation expires and adult media stays protected through every playlist level', () => {
  let time = 1_800_000_000_000;
  const access = createAgeAccess('age-test', { now: () => time });
  const issued = access.issue();
  assert.equal(access.valid(issued.token), true);
  assert.throws(() => access.require({ age: '18+' }, issued.token + 'x'), error => error.code === 'AGE_REQUIRED');
  assert.throws(() => createAgeAccess('other', { now: () => time }).require({ age: '' }, issued.token), error => error.status === 403);
  const media = createMediaRelay('test');
  const base = 'https://play.dreamerscast.com/hls/fixture/master.m3u8';
  const wrapped = media.wrap(base, { adult: true });
  assert.equal(media.read(wrapped.slice('/media/'.length)).adult, true);
  const playlist = media.rewritePlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:5,\nsegment.ts\n', base, 2_000_000, { adult: true, ageToken: issued.token });
  const children = [...playlist.matchAll(/\/media\/([A-Za-z0-9_.-]+)\?age=([^"\n]+)/g)];
  assert.equal(children.length, 2);
  for (const child of children) { assert.equal(media.read(child[1]).adult, true); assert.equal(access.valid(decodeURIComponent(child[2])), true); }
  time = issued.expiresAt;
  assert.equal(access.valid(issued.token), false);
});
