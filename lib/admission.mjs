export function createAdmission({ now = Date.now, maximumClients = 10_000, mediaPerMinute = 900, mediaBurst = 120, maxConcurrentMedia = 32, maxConcurrentMediaPerClient = 6 } = {}) {
  const buckets = new Map();
  const activeByClient = new Map();
  let activeMedia = 0;

  function media(address) {
    const key = String(address || 'unknown').slice(0, 128);
    const time = now();
    let bucket = buckets.get(key);
    if (!bucket) {
      if (buckets.size >= maximumClients) {
        let oldest;
        for (const [candidate, value] of buckets) {
          if (!activeByClient.has(candidate) && (!oldest || value.seenAt < oldest[1].seenAt)) oldest = [candidate, value];
        }
        if (oldest) buckets.delete(oldest[0]);
        else return { allowed: false, status: 503, retryAfter: 1, release() {} };
      }
      bucket = { tokens: mediaBurst, updatedAt: time, seenAt: time };
      buckets.set(key, bucket);
    }

    const refillPerMs = mediaPerMinute / 60_000;
    bucket.tokens = Math.min(mediaBurst, bucket.tokens + Math.max(0, time - bucket.updatedAt) * refillPerMs);
    bucket.updatedAt = time;
    bucket.seenAt = time;
    // Refresh LRU position so a burst of one-time addresses cannot evict active clients.
    buckets.delete(key);
    buckets.set(key, bucket);

    if (bucket.tokens < 1) return { allowed: false, status: 429, retryAfter: Math.max(1, Math.ceil((1 - bucket.tokens) / refillPerMs / 1000)), release() {} };
    if (activeMedia >= maxConcurrentMedia || (activeByClient.get(key) || 0) >= maxConcurrentMediaPerClient) {
      return { allowed: false, status: 503, retryAfter: 1, release() {} };
    }

    bucket.tokens -= 1;
    activeMedia += 1;
    activeByClient.set(key, (activeByClient.get(key) || 0) + 1);
    let released = false;
    return {
      allowed: true,
      release() {
        if (released) return;
        released = true;
        activeMedia -= 1;
        const count = (activeByClient.get(key) || 1) - 1;
        if (count) activeByClient.set(key, count); else activeByClient.delete(key);
      },
    };
  }

  return { media, stats: () => ({ trackedClients: buckets.size, activeMedia }) };
}

export function createConcurrencyGate({ maximum = 8, maximumQueued = 32 } = {}) {
  let active = 0;
  const queue = [];

  function drain() {
    while (active < maximum && queue.length) {
      const entry = queue.shift();
      if (entry.signal?.aborted) {
        entry.cleanup();
        entry.reject(entry.signal.reason || new Error('The upstream request was aborted.'));
        continue;
      }
      entry.cleanup();
      active += 1;
      let released = false;
      entry.resolve(() => {
        if (released) return;
        released = true;
        active -= 1;
        drain();
      });
    }
  }

  function acquire({ signal } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason || new Error('The upstream request was aborted.'));
    if (active >= maximum && queue.length >= maximumQueued) {
      const error = new Error('Too many concurrent upstream requests.');
      error.status = 503;
      error.retryAfter = 1;
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const entry = { signal, resolve, reject, cleanup() { signal?.removeEventListener('abort', abort); } };
      const abort = () => {
        const index = queue.indexOf(entry);
        if (index >= 0) {
          queue.splice(index, 1);
          entry.cleanup();
          reject(signal.reason || new Error('The upstream request was aborted.'));
        }
      };
      if (signal) signal.addEventListener('abort', abort, { once: true });
      queue.push(entry);
      drain();
    });
  }

  async function run(task, options) {
    if (typeof task !== 'function') throw new TypeError('task must be a function.');
    const release = await acquire(options);
    try { return await task(); }
    finally { release(); }
  }

  return { acquire, run, stats: () => ({ active, queued: queue.length }) };
}

export const upstreamRequests = createConcurrencyGate({ maximum: 8, maximumQueued: 32 });
