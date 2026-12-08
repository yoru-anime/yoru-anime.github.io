import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdmission, createConcurrencyGate } from '../lib/admission.mjs';
import { readTextLimited } from '../lib/response-body.mjs';

test('limits concurrent and bursty media streams per client and releases exactly once', () => {
  const admission = createAdmission({ mediaBurst: 2, mediaPerMinute: 1, maxConcurrentMedia: 3, maxConcurrentMediaPerClient: 1 });
  const first = admission.media('198.51.100.1');
  assert.equal(first.allowed, true);
  const blockedByConcurrency = admission.media('198.51.100.1');
  assert.deepEqual([blockedByConcurrency.allowed, blockedByConcurrency.status], [false, 503]);
  const anotherClient = admission.media('198.51.100.2');
  assert.equal(anotherClient.allowed, true);
  first.release();
  first.release();
  assert.equal(admission.stats().activeMedia, 1);
  anotherClient.release();
  assert.equal(admission.media('198.51.100.1').allowed, true);
  const exhausted = admission.media('198.51.100.1');
  assert.deepEqual([exhausted.allowed, exhausted.status, exhausted.retryAfter], [false, 429, 60]);
});

test('bounds tracked client buckets', () => {
  const admission = createAdmission({ maximumClients: 2, mediaBurst: 2 });
  admission.media('a').release();
  admission.media('b').release();
  admission.media('c').release();
  assert.equal(admission.stats().trackedClients, 2);
});

test('does not evict an active client bucket to admit an address churn request', () => {
  const admission = createAdmission({ maximumClients: 1, mediaBurst: 2, mediaPerMinute: 1, maxConcurrentMediaPerClient: 2 });
  const active = admission.media('198.51.100.10');
  const churnedClient = admission.media('198.51.100.11');
  assert.deepEqual([churnedClient.allowed, churnedClient.status], [false, 503]);
  active.release();
  const remainingBurst = admission.media('198.51.100.10');
  assert.equal(remainingBurst.allowed, true);
  remainingBurst.release();
  assert.equal(admission.media('198.51.100.10').status, 429);
});

test('bounds concurrent upstream requests and drops queued work after abort', async () => {
  const gate = createConcurrencyGate({ maximum: 1, maximumQueued: 1 });
  let finish;
  const first = gate.run(() => new Promise(resolve => { finish = resolve; }));
  const controller = new AbortController();
  const second = gate.run(() => 'never', { signal: controller.signal });
  const overflow = gate.run(() => 'overflow');
  await assert.rejects(overflow, error => error.status === 503 && error.retryAfter === 1);
  controller.abort(new Error('cancel queued request'));
  await assert.rejects(second, /cancel queued request/);
  finish('finished');
  assert.equal(await first, 'finished');
  assert.deepEqual(gate.stats(), { active: 0, queued: 0 });
});

test('an acquired upstream slot stays held until the caller releases it', async () => {
  const gate = createConcurrencyGate({ maximum: 1, maximumQueued: 1 });
  const release = await gate.acquire();
  assert.deepEqual(gate.stats(), { active: 1, queued: 0 });
  const waiting = gate.run(() => 'stream finished');
  assert.deepEqual(gate.stats(), { active: 1, queued: 1 });
  release();
  release();
  assert.equal(await waiting, 'stream finished');
  assert.deepEqual(gate.stats(), { active: 0, queued: 0 });
});

test('reads upstream text under a hard byte limit including unknown content length', async () => {
  assert.equal(await readTextLimited(new Response('small'), 5), 'small');
  await assert.rejects(readTextLimited(new Response('large'), 2), /exceeded its size limit/);
  await assert.rejects(readTextLimited(new Response('x'.repeat(8), { headers: { 'content-length': '8' } }), 4), /exceeded its size limit/);
});
