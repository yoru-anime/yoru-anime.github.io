import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { analysisKey, validateAnalysis, transcriptVtt, createMediaAnalysis } from '../lib/media-analysis.mjs';
import { createAgeAccess } from '../lib/age-access.mjs';
import { createMediaRelay } from '../lib/media.mjs';

const episode = { provider: 'dreamcast', sourceUrl: 'https://dreamerscast.com/home/release/1-fixture', number: 1, age: '18+', sources: { 480: 'https://play.dreamerscast.com/hls/fixture/480.m3u8?session=1' } };
const result = { version: 1, duration: 1440, opening: { startAt: 20, endAt: 109 }, ending: { startAt: 1300, endAt: 1390 }, ads: [{ startAt: 9, endAt: 17, action: 'mute', brand: '1xbet', confidence: .96 }], transcript: [{ startAt: 10, endAt: 12, text: 'Слова <script> & текст' }] };

test('analysis identities isolate studios, episodes and changed source paths while ignoring expiring query tokens', () => {
  assert.equal(analysisKey(episode), analysisKey({ ...episode, sources: { 480: episode.sources[480].replace('session=1', 'session=2') } }));
  for (const other of [{ ...episode, provider: 'anidub' }, { ...episode, number: 2 }, { ...episode, sources: { 480: 'https://play.dreamerscast.com/hls/different/480.m3u8' } }]) assert.notEqual(analysisKey(episode), analysisKey(other));
});

test('only corroborated ad insertions can skip and generated subtitles escape markup', () => {
  assert.equal(validateAnalysis(result).ads[0].action, 'mute');
  assert.throws(() => validateAnalysis({ ...result, ads: [{ ...result.ads[0], action: 'skip' }] }), /Неподтверждённые/);
  const skip = { ...result.ads[0], action: 'skip', confidence: .99, evidence: 'fullscreen-ocr-and-speech' };
  assert.equal(validateAnalysis({ ...result, ads: [skip] }).ads[0].action, 'skip');
  assert.throws(() => validateAnalysis({ ...result, ads: [{ ...skip, endAt: 2000 }] }));
  const vtt = transcriptVtt(result.transcript);
  assert.match(vtt, /00:00:10\.000 --> 00:00:12\.000/);
  assert.ok(vtt.includes('&lt;script&gt; &amp;'));
});

test('persistent queue deduplicates requests, rejects unauthorized/stale writes and protects adult subtitles', async t => {
  const secret = 'a'.repeat(64);
  const release = { alias: 'dreamcast-1', age: '18+' };
  const analysis = await createMediaAnalysis(':memory:', { workerSecret: secret, releaseLoader: async () => release, episodeLoader: async (_, __, number) => { if (number !== 1) throw new Error('no more episodes'); return { ...episode, number }; } });
  t.after(() => analysis.close());
  const access = createAgeAccess('age');
  const call = async (action, body, token = secret) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.method = 'POST'; req.headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
    let data;
    await analysis.handleWorker(req, {}, `/internal/analysis/${action}`, (_, status, value) => { assert.equal(status, 200); data = value; }, { media: createMediaRelay('media'), ageAccess: access });
    return data;
  };
  const queued = await analysis.request(release, episode);
  assert.equal(queued.status, 'queued');
  assert.equal((await analysis.request(release, episode)).key, queued.key);
  await assert.rejects(() => call('claim', {}, 'wrong'), error => error.status === 403);
  const { job } = await call('claim', { key: queued.key });
  assert.equal(job.key, queued.key);
  assert.equal((await call('claim', {})).job, null);
  await assert.rejects(() => call('complete', { key: job.key, lease: 'b'.repeat(48), result }), error => error.status === 409);
  await call('complete', { key: job.key, lease: job.lease, result });
  const ready = await analysis.request(release, episode);
  assert.equal(ready.status, 'ready');
  assert.deepEqual(ready.opening, result.opening);
  assert.equal(ready.transcript, undefined);
  await assert.rejects(() => analysis.subtitles(job.key, access, ''), error => error.code === 'AGE_REQUIRED');
  assert.match(await analysis.subtitles(job.key, access, access.issue().token), /WEBVTT/);
  await assert.rejects(() => call('complete', { key: job.key, lease: job.lease, result }), error => error.status === 409);
});
