import test from 'node:test';
import assert from 'node:assert/strict';
import { createUploadQueue } from '../src/mobile/uploadQueue.ts';

test('originals upload one at a time in selection order, including additions during a transfer', async () => {
  const calls = [];
  const first = Promise.withResolvers();
  const queue = createUploadQueue(async (path, progress) => {
    calls.push(path);
    progress(42);
    if (path === 'a.jpg') await first.promise;
    return path === 'b.raw' ? 'existing' : 'uploaded';
  });
  const done = queue.add(['a.jpg', 'b.raw']);
  queue.add(['a.jpg', 'c.jpg']);
  assert.deepEqual(calls, ['a.jpg']);
  assert.deepEqual(queue.items(), [
    { path: 'a.jpg', status: 'uploading', percent: 42 },
    { path: 'b.raw', status: 'queued' },
    { path: 'c.jpg', status: 'queued' },
  ]);
  first.resolve();
  await done;
  assert.deepEqual(calls, ['a.jpg', 'b.raw', 'c.jpg']);
  assert.deepEqual(
    queue.items().map((row) => row.status),
    ['uploaded', 'existing', 'uploaded'],
  );
});

test('a disconnect does not block later files and only the failed file can be retried', async () => {
  const calls = [];
  const queue = createUploadQueue(async (path) => {
    calls.push(path);
    if (calls.length === 2) throw 'offline';
    return path === 'b' ? 'existing' : 'uploaded';
  });
  await queue.add(['a', 'b', 'c']);
  assert.deepEqual(queue.items()[1], { path: 'b', status: 'failed', error: 'offline' });
  assert.deepEqual(calls, ['a', 'b', 'c']);
  await queue.retry('a');
  await queue.retry('b');
  await queue.retry('b');
  await queue.add(['a', 'b', 'c']);
  assert.deepEqual(calls, ['a', 'b', 'c', 'b']);
  assert.deepEqual(
    queue.items().map((row) => row.status),
    ['uploaded', 'uploaded', 'existing'],
  );
});

test('retrying during another upload keeps that transfer intact and appends the retry', async () => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const calls = [];
  const queue = createUploadQueue(async (path, progress) => {
    calls.push(path);
    if (calls.length === 1) throw 'offline';
    if (path === 'b') {
      started.resolve(progress);
      await finish.promise;
    }
    return 'uploaded';
  });
  const done = queue.add(['a', 'b', 'c']);
  const progress = await started.promise;
  queue.retry('a');
  queue.retry('a');
  progress(80);
  const mid = queue.items();
  finish.resolve();
  await done;
  assert.deepEqual(mid[0], { path: 'b', status: 'uploading', percent: 80 });
  assert.deepEqual(calls, ['a', 'b', 'c', 'a']);
});

test('discarding an account queue prevents further transfers even after a late response', async () => {
  const calls = [];
  const finish = Promise.withResolvers();
  const queue = createUploadQueue(async (path) => {
    calls.push(path);
    await finish.promise;
    return 'uploaded';
  });
  const done = queue.add(['a', 'b']);
  queue.clear();
  finish.resolve();
  await done;
  assert.deepEqual(calls, ['a']);
  assert.deepEqual(queue.items(), []);
});

test('a paused transfer survives restart and resumes only unconfirmed originals when Wi-Fi returns', async () => {
  let saved;
  const save = async (job) => {
    saved = structuredClone(job);
  };
  const reached = Promise.withResolvers();
  const calls = [];
  const first = createUploadQueue(
    async (path, report, job, signal) => {
      calls.push(path);
      if (path === 'a') return { status: 'uploaded', assetId: 'original-a' };
      report(47);
      reached.resolve(job.id);
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject('cancelled')));
    },
    { save, network: 'mobile' },
  );
  const queued = first.add(['a', 'b', 'c'], { source: 'DCIM' });
  await queued;
  assert.deepEqual(calls, []);
  const running = first.connection('wifi');
  const id = await reached.promise;
  await first.pause(id, true);
  await running;
  first.clear();

  const resumed = createUploadQueue(
    async (path) => {
      calls.push(path);
      return path === 'b' ? 'existing' : 'uploaded';
    },
    { jobs: [saved], network: 'offline', save },
  );
  await resumed.connection('wifi');
  assert.deepEqual(calls, ['a', 'b']);
  assert.equal(resumed.jobs()[0].source, 'DCIM');
  assert.equal(resumed.items()[0].assetId, 'original-a');
  await resumed.connection('mobile');
  await resumed.pause(id, false);
  assert.deepEqual(calls, ['a', 'b']);
  await resumed.connection('wifi');
  assert.deepEqual(calls, ['a', 'b', 'b', 'c']);
  assert.deepEqual(
    resumed.items().map(({ status }) => status),
    ['uploaded', 'existing', 'uploaded'],
  );
});

test('no bytes are sent until durable storage succeeds and mobile data requires explicit consent', async () => {
  const calls = [];
  let full = true;
  const queue = createUploadQueue(
    async (path) => {
      calls.push(path);
      if (path === 'a') throw 'source';
      return 'uploaded';
    },
    {
      network: 'mobile',
      save: async () => {
        if (full) throw Error('full');
      },
    },
  );
  await queue.add(['a', 'b']);
  const { id } = queue.jobs()[0];
  await queue.allowMobile(id, true);
  assert.equal(queue.storageError, true);
  assert.deepEqual(calls, []);
  full = false;
  await queue.retrySave();
  assert.deepEqual(calls, ['a', 'b']);
  await queue.retryJob(id, 'source');
  assert.deepEqual(calls, ['a', 'b', 'a']);
});

test('a late cancellation after Wi-Fi has returned cannot strand a transfer', async () => {
  const started = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  const calls = [];
  const queue = createUploadQueue(async (path) => {
    calls.push(path);
    if (calls.length === 1) {
      started.resolve();
      await cancelled.promise;
      throw 'wifi';
    }
    return 'existing';
  });
  const done = queue.add(['a']);
  await started.promise;
  await queue.connection('mobile');
  await queue.connection('wifi');
  cancelled.resolve();
  await done;
  assert.deepEqual(calls, ['a', 'a']);
  assert.equal(queue.items()[0].status, 'existing');
});
