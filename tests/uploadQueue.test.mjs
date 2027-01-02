import test from 'node:test';
import assert from 'node:assert/strict';
import { createUploadQueue, overlap, reservedUploads } from '../src/mobile/uploadQueue.ts';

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
  await queue.retry(queue.jobs()[0].id, 'a');
  await queue.retry(queue.jobs()[0].id, 'b');
  await queue.retry(queue.jobs()[0].id, 'b');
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
  queue.retry(queue.jobs()[0].id, 'a');
  queue.retry(queue.jobs()[0].id, 'a');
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
  await assert.rejects(queue.add(['a', 'b']), /storage/);
  assert.deepEqual(queue.jobs(), []);
  assert.deepEqual(calls, []);
  full = false;
  await queue.add(['a', 'b']);
  const { id } = queue.jobs()[0];
  assert.deepEqual(calls, []);
  await queue.allowMobile(id, true);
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

test('copying the card offline finishes before any upload, including a network change during the copy', async () => {
  const events = [];
  const first = Promise.withResolvers();
  const next = Promise.withResolvers();
  const queue = createUploadQueue(
    async (path, _, job) => {
      events.push('upload ' + path);
      assert.deepEqual(
        job.items.map((row) => row.copy),
        ['digest-a', 'digest-b'],
      );
      return 'uploaded';
    },
    {
      network: 'offline',
      stage: async (path) => {
        events.push('copy ' + path);
        if (path === 'a') await first.promise;
        else await next.promise;
        return 'digest-' + path;
      },
    },
  );
  const done = queue.add(['a', 'b'], { stage: true, card: true });
  assert.equal(queue.items()[0].status, 'copying');
  await queue.connection('wifi');
  first.resolve();
  next.resolve();
  await done;
  assert.deepEqual(events, ['copy a', 'copy b', 'upload a', 'upload b']);
  assert.deepEqual(
    queue.items().map((row) => row.status),
    ['uploaded', 'uploaded'],
  );
});

test('after restart with no card the staged files are revalidated, then retried from the same copies on Wi-Fi', async () => {
  let saved;
  const copies = new Map();
  const events = [];
  let card = true;
  const options = {
    network: 'offline',
    save: async (job) => {
      saved = structuredClone(job);
    },
    stage: async (path, job) => {
      const key = job.id + path;
      if (!copies.has(key) && !card) throw 'source';
      events.push((copies.has(key) ? 'verify ' : 'copy ') + path);
      copies.set(key, 'digest-' + path);
      return copies.get(key);
    },
  };
  const upload = async (path) => {
    events.push('send ' + path);
    if (path === 'a' && events.filter((event) => event === 'send a').length === 1) throw 'offline';
    return 'existing';
  };
  const queue = createUploadQueue(upload, options);
  await queue.add(['a', 'b'], { stage: true });
  assert.deepEqual(events, ['copy a', 'copy b']);
  queue.clear();
  card = false;
  const resumed = createUploadQueue(upload, { ...options, jobs: [saved] });
  await resumed.connection('mobile');
  assert.deepEqual(events, ['copy a', 'copy b', 'verify a', 'verify b']);
  await resumed.connection('wifi');
  await resumed.retryJob(saved.id);
  assert.deepEqual(events.slice(4), ['send a', 'send b', 'send a']);
  assert.deepEqual(
    saved.items.map((row) => row.copy),
    ['digest-a', 'digest-b'],
  );
});

test('partial card reads and space errors allow verified uploads, then recover only missing copies', async () => {
  for (const reason of ['source', 'no-space', 'missing-copy']) {
    let blocked = true;
    const copies = [];
    const sent = [];
    const queue = createUploadQueue(
      async (path) => {
        sent.push(path);
        return 'uploaded';
      },
      {
        stage: async (path) => {
          copies.push(path);
          if (blocked && path === 'b') throw reason;
          return 'digest-' + path;
        },
      },
    );
    await queue.add(['a', 'b', 'c'], { stage: true });
    assert.deepEqual(sent, ['a', 'c']);
    assert.deepEqual(queue.items()[1], { path: 'b', status: 'failed', error: reason });
    blocked = false;
    await queue.retry(queue.jobs()[0].id, 'b');
    assert.deepEqual(copies, ['a', 'b', 'c', 'b']);
    assert.deepEqual(sent.sort(), ['a', 'b', 'c']);
  }
});

test('one account queues a source checksum only once, even through different grants or after restart', async () => {
  const calls = [];
  const upload = async (path) => {
    calls.push(path);
    return 'uploaded';
  };
  const photos = {
    'source:folder': { name: 'same.JPG', checksum: 'a'.repeat(40) },
    'source:card': { name: 'other.JPG', checksum: 'a'.repeat(40) },
    'source:second': { name: 'same.JPG', checksum: 'b'.repeat(40) },
  };
  const first = createUploadQueue(upload, { network: 'offline' });
  await first.add(['source:folder', 'source:card'], { files: photos });
  await first.add(['source:card', 'source:second'], { files: photos });
  assert.equal(first.jobs().length, 2);
  const next = createUploadQueue(upload, { jobs: first.jobs(), network: 'offline' });
  await next.add(['source:card'], { files: photos });
  await next.connection('wifi');
  // Some providers don't change the path or timestamp when a file is replaced.
  await next.add(['source:folder'], { files: { 'source:folder': { name: 'same.JPG', checksum: 'c'.repeat(40) } } });
  assert.deepEqual(calls, ['source:folder', 'source:second', 'source:folder']);
  // A subsequent eligible request (e.g. after permanent deletion) cannot be vetoed by history.
  await next.add(['source:card'], { files: photos });
  assert.equal(calls.length, 4);
  await createUploadQueue(upload).add(['source:card'], { files: photos });
  assert.equal(calls.at(-1), 'source:card');
});

test('mixed album jobs persist the new album and retry only missing assignments after restart', async () => {
  const calls = [];
  let saved;
  let denied = true;
  const options = {
    save: async (job) => {
      saved = structuredClone(job);
    },
    album: {
      create: async (name) => {
        calls.push('create ' + name);
        return 'trip';
      },
      add: async (id, assetId) => {
        calls.push(id + ' ' + assetId);
        if (assetId === '2' && denied) throw 'forbidden';
      },
    },
  };
  const upload = async (path) => {
    calls.push('upload ' + path);
    return { status: path === '9' ? 'existing' : 'uploaded', assetId: path };
  };
  const queue = createUploadQueue(upload, options);
  await queue.add(['8', '9', '10'], {
    album: { name: 'Trip', assets: ['1', '2', '3', '4', '5', '6', '7'] },
  });
  assert.deepEqual(calls, [
    'upload 8',
    'upload 9',
    'upload 10',
    'create Trip',
    'trip 1',
    'trip 2',
    'trip 3',
    'trip 4',
    'trip 5',
    'trip 6',
    'trip 7',
    'trip 8',
    'trip 9',
    'trip 10',
  ]);
  assert.equal(saved.album.error, 'forbidden');
  assert.equal(saved.album.id, 'trip');
  assert.deepEqual(saved.album.remaining, ['2']);
  queue.clear();
  calls.length = 0;
  denied = false;
  const resumed = createUploadQueue(upload, { ...options, jobs: [saved], network: 'offline' });
  await resumed.retryJob(saved.id);
  assert.deepEqual(calls, []);
  await resumed.connection('wifi');
  assert.deepEqual(calls, ['trip 2']);
  assert.deepEqual(saved.album.remaining, []);
  assert.equal(saved.album.error, undefined);
});

test('existing targets survive pauses during staged uploads and one asset is added only once', async () => {
  const events = [];
  const started = Promise.withResolvers();
  const next = Promise.withResolvers();
  const queue = createUploadQueue(
    async (path) => {
      events.push('upload ' + path);
      return { status: 'existing', assetId: path === 'b' ? '1' : '2' };
    },
    {
      stage: async (path) => 'checksum-' + path,
      album: {
        add: async (id, assetId) => {
          events.push([id, assetId]);
          started.resolve();
          await next.promise;
        },
      },
    },
  );
  const run = queue.add(['a', 'b', 'c'], { stage: true, album: { id: 'existing', name: 'Prints' } });
  await started.promise;
  const { id } = queue.jobs()[0];
  await queue.pause(id, true);
  next.resolve();
  await run;
  assert.deepEqual(events, ['upload a', 'upload b', 'upload c', ['existing', '2']]);
  await queue.pause(id, false);
  assert.deepEqual(events.slice(3), [
    ['existing', '2'],
    ['existing', '1'],
  ]);
});

test('a lost create response requires explicit target selection and never triggers a second automatic create', async () => {
  const events = [];
  const options = {
    album: {
      create: async () => {
        events.push('create');
        throw 'offline';
      },
      add: async (id, assetId) => events.push([id, assetId]),
    },
  };
  const upload = async () => ({ status: 'uploaded', assetId: 'original' });
  const queue = createUploadQueue(upload, options);
  await queue.add(['original.jpg'], { album: { name: 'Lost', assets: ['remote'] } });
  const job = queue.jobs()[0];
  const resumed = createUploadQueue(upload, { ...options, jobs: [job] });
  await resumed.retryJob(job.id);
  assert.deepEqual(events, ['create']);
  await resumed.retryAlbum(job.id, { id: 'found', name: 'Lost' });
  assert.deepEqual(events, ['create', ['found', 'remote'], ['found', 'original']]);
});

test('a different checksum after restart blocks only the damaged copy until the original is copied again', async () => {
  let saved;
  const sent = [];
  const upload = async (path) => {
    sent.push(path);
    return 'uploaded';
  };
  const options = {
    network: 'offline',
    save: async (job) => {
      saved = structuredClone(job);
    },
    stage: async (path) => 'digest-' + path,
  };
  const queue = createUploadQueue(upload, options);
  await queue.add(['a', 'b'], {
    stage: true,
    files: { a: { name: 'one.jpg', checksum: 'digest-a' }, b: { name: 'two.jpg', checksum: 'digest-b' } },
  });
  queue.clear();
  let damaged = true;
  const resumed = createUploadQueue(upload, {
    ...options,
    jobs: [saved],
    stage: async (path) => (damaged && path === 'b' ? 'wrong-file' : 'digest-' + path),
  });
  await resumed.connection('wifi');
  assert.deepEqual(sent, ['a']);
  assert.equal(resumed.items()[1].error, 'missing-copy');
  damaged = false;
  await resumed.retryJob(saved.id);
  assert.deepEqual(sent, ['a', 'b']);
});

test('completed history does not authorize an album write without renewed confirmation', async () => {
  const events = [];
  const files = { card: { name: 'one', checksum: 'a' }, phone: { name: 'two', checksum: 'a' } };
  const queue = createUploadQueue(
    async (path) => {
      events.push(path);
      return { status: 'uploaded', assetId: 'original' };
    },
    { album: { add: async (id, assetId) => events.push([id, assetId]) } },
  );
  await queue.add(['card'], { files });
  await queue.add(['phone'], { files, album: { id: 'existing', name: 'Trip', assets: ['remote'] } });
  assert.deepEqual(events, ['card', 'phone', ['existing', 'remote'], ['existing', 'original']]);
});

test('card removal blocks outstanding reads until the same grant returns, without replacing the job', async () => {
  const source = { volume: '1234-ABCD', tree: 'tree:1234/DCIM', name: 'DCIM', card: true };
  const attached = [{ volume: source.volume, sources: [source] }];
  const reading = Promise.withResolvers();
  const interrupted = Promise.withResolvers();
  const calls = [];
  const queue = createUploadQueue(async (path, _, job) => {
    calls.push([path, job.id, job.files[path].checksum]);
    if (calls.length === 2) {
      reading.resolve();
      await interrupted.promise;
      throw 'source';
    }
    return 'uploaded';
  });
  const paths = ['source:a', 'source:b', 'source:c'];
  await queue.mount(attached);
  assert.deepEqual(calls, []);
  const running = queue.add(paths, {
    ...source,
    files: Object.fromEntries(paths.map((path, i) => [path, { name: 'IMG.JPG', checksum: String(i).repeat(40) }])),
  });
  await reading.promise;
  const { id } = queue.jobs()[0];
  queue.mount([]);
  interrupted.resolve();
  await running;
  assert.equal(queue.access(source), 'missing');
  await queue.mount([{ volume: '5678-EFAB', sources: [{ ...source, tree: 'tree:5678/DCIM' }] }]);
  assert.equal(queue.access(source), 'missing');
  await queue.mount([{ volume: source.volume, sources: [] }]);
  assert.equal(queue.access(source), 'permission');
  assert.equal(calls.length, 2);
  await queue.mount(attached);
  assert.deepEqual(calls, [
    ['source:a', id, '0'.repeat(40)],
    ['source:b', id, '1'.repeat(40)],
    ['source:b', id, '1'.repeat(40)],
    ['source:c', id, '2'.repeat(40)],
  ]);
  assert.equal(queue.jobs().length, 1);
  assert.ok(queue.items().every((row) => row.status === 'uploaded'));
});

test('reinsertion before Android reports the interrupted read retries only that file, even when staging offline', async () => {
  const source = { volume: '1234-ABCD', tree: 'tree:1234/DCIM', name: 'DCIM', card: true };
  const attached = [{ volume: source.volume, sources: [source] }];
  const reading = Promise.withResolvers();
  const interrupted = Promise.withResolvers();
  const copies = [];
  const sent = [];
  const upload = async (path) => {
    sent.push(path);
    return 'uploaded';
  };
  const queue = createUploadQueue(upload, {
    network: 'offline',
    stage: async (path) => {
      copies.push(path);
      if (copies.length === 2) {
        reading.resolve();
        await interrupted.promise;
        throw 'source';
      }
      return path + '-digest';
    },
  });
  await queue.mount(attached);
  const running = queue.add(['a', 'b'], { ...source, stage: true });
  await reading.promise;
  queue.mount([]);
  queue.mount(attached);
  interrupted.resolve();
  await running;
  assert.deepEqual(copies, ['a', 'b', 'b']);
  const resumed = createUploadQueue(upload, {
    jobs: queue.jobs(),
    stage: async (path, _, expected) => {
      assert.equal(expected, path + '-digest');
      return expected;
    },
  });
  await resumed.mount([]);
  assert.deepEqual(sent, ['a', 'b']);
});

test('all 15 copies survive a failure in any position and restart until every confirmation is durable, including duplicates', async () => {
  for (const [autoRemove, failedIndex] of [
    [undefined, 14],
    [false, 14],
    [undefined, 0],
    [false, 0],
  ]) {
    const paths = Array.from({ length: 15 }, (_, i) => 'source:' + i);
    const copies = new Set();
    const removed = [];
    let saved;
    let card = true;
    const upload = async (path) => {
      if (card && path === paths[failedIndex]) throw 'unconfirmed';
      return { status: path === paths[0] ? 'existing' : 'uploaded', assetId: 'asset-' + path };
    };
    const options = {
      save: async (job) => {
        await Promise.resolve();
        saved = structuredClone(job);
      },
      stage: async (path) => {
        if (!card && !copies.has(path)) throw 'source';
        copies.add(path);
        return 'digest-' + path;
      },
      removeCopies: async (job) => {
        removed.push({ id: job.id, confirmed: saved.items.filter((item) => item.assetId).length });
        for (const item of job.items) copies.delete(item.path);
      },
    };
    const first = createUploadQueue(upload, options);
    await first.add(paths, { card: true, stage: true, autoRemove });
    const id = saved.id;
    assert.equal(saved.items.filter((item) => item.assetId).length, 14);
    assert.deepEqual([...copies], paths);
    first.clear();
    card = false;
    const resumed = createUploadQueue(upload, { ...options, jobs: [saved] });
    await resumed.connection('wifi');
    await resumed.removeCopies(id);
    assert.deepEqual([...copies], paths);
    assert.deepEqual(removed, []);
    await resumed.retryJob(id);
    if (autoRemove === false) {
      assert.deepEqual([...copies], paths);
      await resumed.removeCopies(id);
    }
    await resumed.removeCopies(id);
    assert.deepEqual(removed, [{ id, confirmed: 15 }]);
    assert.equal(copies.size, 0);
    assert.equal(saved.cleanup, 'done');
  }
});

test('late upload success after cancellation or an uncommitted confirmation cannot remove copies', async () => {
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  const removed = [];
  let full = true;
  const queue = createUploadQueue(
    async () => {
      started.resolve();
      return response.promise;
    },
    {
      stage: async () => 'digest',
      save: async (job) => {
        if (job.items[0].assetId && full) throw 'full';
      },
      removeCopies: async (job) => removed.push(job.id),
    },
  );
  const pending = queue.add(['source:a'], { stage: true });
  await started.promise;
  const { id } = queue.jobs()[0];
  await queue.pause(id, true);
  response.resolve({ status: 'uploaded', assetId: 'original' });
  await pending;
  assert.equal(queue.items()[0].status, 'queued');
  await queue.pause(id, false);
  assert.equal(queue.storageError, true);
  await queue.removeCopies(id);
  assert.deepEqual(removed, []);
  full = false;
  await queue.retrySave();
  assert.deepEqual(removed, [id]);
});

test('interrupted manual cleanup resumes only that job, without reuploading or repeating album assignments', async () => {
  const saved = new Map();
  const calls = [];
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let removing = false;
  const options = {
    stage: async (path) => path,
    save: async (job) => saved.set(job.id, structuredClone(job)),
    album: { add: async (id, assetId) => calls.push([id, assetId]) },
    removeCopies: async (job) => {
      calls.push(job.id);
      if (!removing) {
        removing = true;
        started.resolve();
        await finish.promise;
      }
    },
  };
  const upload = async (path) => {
    calls.push(path);
    return { status: 'existing', assetId: path };
  };
  const first = createUploadQueue(upload, options);
  await first.add(['phone']);
  await first.add(['source:one'], { stage: true, autoRemove: false });
  await first.add(['source:two'], { stage: true, autoRemove: false, album: { id: 'travel', name: 'Trip' } });
  const [direct, keep, remove] = first.jobs();
  await first.removeCopies(direct.id);
  const pending = first.removeCopies(remove.id);
  await started.promise;
  await first.removeCopies(remove.id);
  first.clear();
  finish.resolve();
  await pending;
  assert.equal(saved.get(remove.id).cleanup, 'requested');
  const second = createUploadQueue(upload, { ...options, jobs: [...saved.values()] });
  await second.connection('offline');
  await second.connection('wifi');
  assert.deepEqual(calls, ['phone', 'source:one', 'source:two', ['travel', 'source:two'], remove.id, remove.id]);
  assert.equal(saved.get(remove.id).cleanup, 'done');
  assert.equal(saved.get(keep.id).cleanup, undefined);
});

test('older jobs keep their copies by default and a missing asset ID prevents manual cleanup', async () => {
  const item = { status: 'uploaded', path: 'source:a', copy: 'digest-a', assetId: 'original' };
  const jobs = [
    { id: 'legacy', stage: true, items: [item] },
    { id: 'unknown', stage: true, items: [{ ...item, assetId: undefined }] },
  ];
  const removed = [];
  const queue = createUploadQueue(assert.fail, {
    jobs,
    removeCopies: async (job) => removed.push(job.id),
  });
  await queue.connection('wifi');
  await queue.removeCopies('unknown');
  assert.deepEqual(removed, []);
  await queue.removeCopies('legacy');
  assert.deepEqual(removed, ['legacy']);
});

test('retrying album membership and retrying an automatic cleanup failure are independent', async () => {
  let failed = true;
  const calls = [];
  const queue = createUploadQueue(
    async (path) => {
      calls.push(path);
      return { status: 'existing', assetId: 'asset' };
    },
    {
      stage: async () => 'verified',
      album: {
        add: async () => {
          calls.push('add');
          if (failed) throw 'offline';
        },
      },
      removeCopies: async () => {
        calls.push('remove');
        if (failed) throw 'storage';
      },
    },
  );
  await queue.add(['source:a'], { stage: true, album: { id: 'album', name: 'Trip' } });
  const { id } = queue.jobs()[0];
  assert.equal(queue.jobs()[0].cleanup, 'failed');
  failed = false;
  await queue.retryJob(id);
  assert.deepEqual(calls, ['source:a', 'remove', 'add', 'add']);
  await queue.removeCopies(id);
  await queue.connection('wifi');
  assert.deepEqual(calls, ['source:a', 'remove', 'add', 'add', 'remove']);
});

test('a card removed after the last local copy stays unnecessary if Android interrupted the final queue write', async () => {
  const sent = [];
  let saved;
  const queue = createUploadQueue(async () => 'uploaded', {
    network: 'offline',
    save: async (job) => {
      if (!job.items[1].copy) saved = structuredClone(job);
    },
    stage: async (path) => path + '-digest',
  });
  const source = { volume: '1234-ABCD', tree: 'tree:1234/DCIM', name: 'DCIM', card: true };
  await queue.mount([{ volume: source.volume, sources: [source] }]);
  await queue.add(['a', 'b'], {
    ...source,
    stage: true,
    files: { a: { name: 'a', checksum: 'a-digest' }, b: { name: 'b', checksum: 'b-digest' } },
  });
  assert.equal(saved.items[1].copy, undefined);
  const resumed = createUploadQueue(
    async (path) => {
      sent.push(path);
      return 'uploaded';
    },
    {
      jobs: [saved],
      stage: async (path, _, expected) => {
        assert.equal(expected, path + '-digest');
        return expected;
      },
    },
  );
  await resumed.mount([]);
  assert.deepEqual(sent, ['a', 'b']);
});

test('a same-card refresh after background removal retries only source errors, without trusting the replacement bytes', async () => {
  const calls = [];
  const source = { volume: '1234-ABCD', tree: 'tree:1234/DCIM', name: 'DCIM', card: true };
  const attached = [{ volume: source.volume, sources: [source] }];
  const queue = createUploadQueue(async (path, _, job) => {
    calls.push(path);
    if (path === 'a') throw 'forbidden';
    if (calls.length === 2 || job.files[path].checksum !== 'new-digest') throw 'source';
    return 'uploaded';
  });
  await queue.mount(attached);
  await queue.add(['a', 'b'], {
    ...source,
    files: { a: { name: '1.JPG', checksum: 'a-digest' }, b: { name: '2.JPG', checksum: 'old-digest' } },
  });
  // No unmount notification was delivered while the app was stopped.
  await queue.mount(attached);
  assert.deepEqual(calls, ['a', 'b', 'b']);
  assert.deepEqual(
    queue.items().map((row) => row.error),
    ['forbidden', 'source'],
  );
});

test('a failed source read returns the existing job for recovery through another grant', async () => {
  const calls = [];
  const files = Object.fromEntries(
    ['lost', 'other', 'later'].map((path) => [path, { name: 'same.JPG', checksum: 'a'.repeat(40) }]),
  );
  const queue = createUploadQueue(async (path) => {
    calls.push(path);
    if (path === 'lost') throw 'source';
    return { status: 'uploaded', assetId: 'original' };
  });
  await queue.add(['lost'], { files });
  const other = await queue.accept(['other'], { files });
  assert.deepEqual(other.ids, [queue.jobs()[0].id]);
  assert.equal(other.originals[0].decision, 'source');
  assert.deepEqual(calls, ['lost']);
});

test('retry targets the requested job when a document path was reused for different content', async () => {
  const calls = [];
  const queue = createUploadQueue(async (path, _, job) => {
    calls.push(job.files[path].checksum);
    if (calls.length <= 2) throw 'source';
    return 'uploaded';
  });
  for (const checksum of ['first', 'second']) {
    await queue.add(['p'], { files: { p: { name: 'same.jpg', checksum } } });
  }
  await queue.retry(queue.jobs()[1].id, 'p');
  assert.deepEqual(calls, ['first', 'second', 'second']);
  assert.deepEqual(
    queue.items().map((row) => row.status),
    ['failed', 'uploaded'],
  );
});

test('acceptance returns durable job identities across grants, preserves a pause and fails closed on write failure', async () => {
  const events = [];
  const persisted = new Map();
  let full = true;
  const save = async (job) => {
    if (full) throw Error('full');
    persisted.set(job.id, structuredClone(job));
  };
  const upload = async (path) => {
    events.push(path);
    return { status: 'uploaded', assetId: path };
  };
  const files = {
    card: { name: 'one.JPG', checksum: 'a'.repeat(40) },
    phone: { name: 'two.JPG', checksum: 'a'.repeat(40) },
  };
  const first = createUploadQueue(upload, { save, network: 'mobile' });
  await assert.rejects(first.accept(['card'], { files, mobile: true }), /storage/);
  assert.deepEqual(first.jobs(), []);
  assert.deepEqual(events, []);
  full = false;
  const [accepted, repeat] = await Promise.all([
    first.accept(['card'], { files }),
    first.accept(['phone'], { files, mobile: true }),
  ]);
  assert.equal(accepted.added, 1);
  assert.equal(repeat.queued, 1);
  assert.deepEqual(repeat.ids, accepted.ids);
  const [id] = accepted.ids;
  assert.equal(persisted.get(id).items[0].path, 'card');
  await first.pause(id, true);
  first.clear();
  const next = createUploadQueue(upload, { save, jobs: [...persisted.values()], network: 'offline' });
  assert.deepEqual((await next.accept(['phone'], { files, mobile: true })).ids, [id]);
  assert.equal(next.jobs()[0].paused, true);
  assert.equal(next.jobs()[0].mobile, false);
  files.card.checksum = 'c'.repeat(40);
  assert.notDeepEqual((await next.accept(['card'], { files })).ids, [id]);
  await assert.rejects(next.accept(['unverified']), /source/);
  assert.deepEqual(events, []);
});

test('overlap through another grant preserves both jobs and assigns every original once per requested album', async () => {
  const sources = Array.from({ length: 130 }, (_, i) => String(i));
  const other = sources.slice(80).map((id) => 'alias-' + id);
  const files = Object.fromEntries(
    [...sources, ...other].map((path) => [
      path,
      { name: path + '.JPG', checksum: Number(path.replace('alias-', '')).toString(16).padStart(40, '0') },
    ]),
  );
  const uploads = [];
  const memberships = [];
  const upload = async (path) => {
    const assetId = path.replace('alias-', '');
    uploads.push(assetId);
    return { status: 'uploaded', assetId };
  };
  const album = { add: async (id, assetId) => memberships.push(id + ':' + assetId) };
  const queue = createUploadQueue(upload, { network: 'offline', album });
  const first = await queue.accept(sources.slice(0, 100), { files, album: { id: 'travel', name: 'Travel' } });
  await queue.pause(first.ids[0], true);
  const request = { files, mobile: true, album: { id: 'family', name: 'Family' } };
  const both = await queue.accept(other, request);
  assert.deepEqual([both.added, both.queued, both.ids.length], [30, 20, 2]);
  assert.deepEqual(
    queue.jobs().map((job) => job.items.length),
    [100, 30],
  );
  assert.equal(queue.jobs()[0].mobile, false);
  await queue.accept(other, request);
  const restored = createUploadQueue(upload, { jobs: structuredClone(queue.jobs()), album });
  await restored.connection('wifi');
  assert.equal(uploads.length, 30);
  assert.equal(memberships.length, 30);
  await restored.pause(first.ids[0], false);
  assert.equal(uploads.length, 130);
  assert.equal(new Set(uploads).size, 130);
  assert.equal(memberships.length, 150);
  assert.equal(new Set(memberships).size, 150);
  assert.equal(memberships.includes('family:79'), false);
  assert.equal(memberships.includes('family:80'), true);
});

test('249 verified originals send after the copy pass and no job can release a card still needed by another job', async () => {
  const paths = Array.from({ length: 250 }, (_, i) => String(i));
  const source = { volume: 'CARD', tree: 'camera', card: true };
  const attached = [{ volume: 'CARD', sources: [source] }];
  const sent = [];
  const copied = [];
  const removed = [];
  let readable = false;
  const queue = createUploadQueue(
    async (path) => {
      assert.equal(copied.length >= 250, true);
      sent.push(path);
      return { status: 'uploaded', assetId: path };
    },
    {
      stage: async (path) => {
        copied.push(path);
        if (path === '7' && !readable) throw 'source';
        return 'hash:' + path;
      },
      removeCopies: async (job) => removed.push(job.id),
    },
  );
  await queue.mount(attached);
  await queue.add(paths, { ...source, stage: true });
  assert.equal(sent.length, 249);
  assert.equal(sent.includes('7'), false);
  assert.deepEqual(removed, []);
  const id = queue.jobs()[0].id;
  assert.equal(queue.cardSafe('CARD'), false);
  await queue.connection('offline');
  await queue.add(['250'], source);
  await queue.pause(queue.jobs()[1].id, true);
  readable = true;
  await queue.retry(id, '7');
  assert.equal(queue.cardSafe('CARD'), false);
  await queue.connection('wifi');
  assert.deepEqual(removed, [id]);
  assert.equal(sent.length, 250);
  await queue.pause(queue.jobs()[1].id, false);
  assert.equal(queue.cardSafe('CARD'), true);
});

test('album recovery retains original confirmations, retries only missing memberships and persists an explicit waiver', async () => {
  const calls = [];
  let saved;
  const opts = {
    save: async (job) => {
      saved = structuredClone(job);
    },
    stage: async (path) => path,
    removeCopies: async () => calls.push('cleanup'),
    album: {
      add: async (id, assetId) => {
        calls.push(id + ':' + assetId);
        if ((id === 'old' && +assetId >= 3) || (id === 'other' && assetId === '14')) throw 'forbidden';
      },
    },
  };
  const upload = async (path) => {
    calls.push('send:' + path);
    return { status: 'uploaded', assetId: path };
  };
  const queue = createUploadQueue(upload, opts);
  await queue.add(
    Array.from({ length: 15 }, (_, i) => String(i)),
    { stage: true, album: { id: 'old', name: 'Trip' } },
  );
  assert.equal(saved.album.remaining.length, 12);
  assert.equal(saved.cleanup, 'done');
  calls.length = 0;
  await queue.retryAlbum(saved.id, { id: 'other', name: 'Prints' });
  assert.equal(calls.length, 12);
  assert.deepEqual(saved.album.remaining, ['14']);
  await queue.skipAlbum(saved.id, 0);
  assert.equal(saved.album.waived, true);
  const reopened = createUploadQueue(upload, { ...opts, jobs: [saved] });
  await reopened.connection('wifi');
  assert.equal(calls.length, 12);
  assert.equal(
    reopened.jobs()[0].items.every((item) => !!item.assetId),
    true,
  );
});

test('the Android executor owns delivery, UI state can pause the same job while progress comes from native snapshots', async () => {
  const sends = [];
  const persisted = [];
  const queue = createUploadQueue(
    async (path) => {
      sends.push(path);
      return 'uploaded';
    },
    { external: true, save: async (job) => persisted.push(structuredClone(job)) },
  );
  const result = await queue.accept(['a'], { files: { a: { name: 'IMG.JPG', checksum: '1'.repeat(40) } } });
  await queue.connection('wifi');
  assert.deepEqual(sends, []);
  const native = structuredClone(persisted.at(-1));
  native.items[0].status = 'uploading';
  native.items[0].percent = 63;
  queue.restore([native]);
  assert.equal(queue.items()[0].percent, 63);
  await queue.pause(result.ids[0], true);
  assert.equal(persisted.at(-1).paused, true);
  assert.deepEqual(sends, []);
});

test('after a lost reply a persisted checksum can recover the owned confirmation without reattaching the card', async () => {
  const files = { card: { name: 'IMG.JPG', checksum: 'c'.repeat(40) } };
  let saved;
  const opts = {
    save: async (job) => {
      saved = structuredClone(job);
    },
  };
  const mounted = { card: true, volume: 'SD', tree: 'folder', files };
  const reached = Promise.withResolvers();
  const first = createUploadQueue(async () => {
    reached.resolve();
    return new Promise(() => {});
  }, opts);
  await first.mount([{ volume: 'SD', sources: [mounted] }]);
  void first.add(['card'], mounted);
  await reached.promise;
  first.clear();
  const verified = [];
  const resumed = createUploadQueue(
    async (path, _, job) => {
      verified.push(job.files[path].checksum);
      return { status: 'existing', assetId: 'own' };
    },
    { ...opts, jobs: [saved] },
  );
  await resumed.mount([]);
  assert.deepEqual(verified, ['c'.repeat(40)]);
  assert.equal(saved.items[0].assetId, 'own');
});

test('the last unreadable file can be replaced only by verified identical bytes or explicitly excluded without a backup', async () => {
  for (const recover of [true, false]) {
    const paths = Array.from({ length: 250 }, (_, n) => String(n));
    const files = Object.fromEntries(
      paths.map((path) => [path, { name: path + '.JPG', checksum: Number(path).toString(16).padStart(40, '0') }]),
    );
    const card = { card: true, volume: 'SD', tree: 'folder', stage: true, files };
    const sent = [];
    const cleanup = [];
    const queue = createUploadQueue(
      async (path) => {
        sent.push(path);
        return { status: 'uploaded', assetId: path };
      },
      {
        stage: async (path) => {
          if (path === '249') throw 'source';
          return files[path === 'elsewhere' ? '249' : path].checksum;
        },
        removeCopies: async (job) => cleanup.push(job.items.length),
      },
    );
    await queue.mount([{ volume: 'SD', sources: [card] }]);
    await queue.add(paths, card);
    const id = queue.jobs()[0].id;
    assert.equal(sent.length, 249);
    assert.deepEqual(cleanup, []);
    const alternate = { tree: 'backup', card: false, name: 'Phone' };
    await assert.rejects(queue.replaceSource(id, '249', { path: 'elsewhere', ...files['0'] }, alternate), /changed/);
    assert.equal(queue.cardSafe('SD'), false);
    if (recover) {
      await queue.replaceSource(id, '249', { path: 'elsewhere', ...files['249'] }, alternate);
      assert.equal(sent.at(-1), 'elsewhere');
      assert.deepEqual(cleanup, [250]);
    } else {
      await queue.exclude(id, '249');
      assert.equal(queue.jobs()[0].excluded[0].name, '249.JPG');
      assert.equal(queue.items().length, 249);
      assert.equal(sent.length, 249);
      assert.deepEqual(cleanup, [249]);
    }
    assert.equal(queue.jobs()[0].id, id);
    assert.equal(queue.cardSafe('SD'), true);
  }
});

test('cancel interrupts networking, retains copies through restart, then retries an explicit discard without another send', async () => {
  const started = Promise.withResolvers();
  let stopped = false;
  const stored = new Map();
  const options = {
    stage: async (path) => path,
    save: async (job) => stored.set(job.id, structuredClone(job)),
    remove: async (id) => stored.delete(id),
  };
  const queue = createUploadQueue(async (_path, _progress, _job, signal) => {
    started.resolve();
    await new Promise((resolve) => signal.addEventListener('abort', resolve));
    stopped = true;
    throw Error('interrupted');
  }, options);
  const sending = queue.add(['a', 'b'], { stage: true, card: true });
  await started.promise;
  const id = queue.jobs()[0].id;
  await queue.cancel(id);
  await sending;
  assert.equal(stopped, true);
  assert.equal(stored.get(id).cancelled, true);
  assert.equal(stored.get(id).cleanup, undefined);
  assert.equal(queue.cardSafe(), true);
  assert.equal(await queue.forget(id), false);
  let discards = 0;
  let sends = 0;
  const restore = () =>
    createUploadQueue(
      async () => {
        sends++;
      },
      {
        ...options,
        jobs: [...stored.values()],
        discardCopies: async () => {
          if (++discards === 1) throw Error('storage');
        },
      },
    );
  const first = restore();
  await first.connection('wifi');
  assert.equal(discards, 0);
  await first.discard(id);
  assert.equal(stored.get(id).cleanup, 'failed');
  assert.equal(await first.forget(id), false);
  const second = restore();
  await second.discard(id);
  assert.equal(stored.get(id).cleanup, 'done');
  assert.equal(await second.forget(id), true);
  assert.equal(stored.size, 0);
  assert.equal(discards, 2);
  assert.equal(sends, 0);
});

test('a later album request keeps exactly its shared staged originals when the first job is cancelled', async () => {
  const calls = [];
  const queue = createUploadQueue(
    async (path, _progress, job) => {
      calls.push(['send', path, job.storageJob ?? job.id]);
      return { status: 'uploaded', assetId: path };
    },
    {
      network: 'offline',
      stage: async (path) => path,
      discardCopies: async (job) => calls.push(['discard', job.id]),
      album: { add: async (id, asset) => calls.push([id, asset]) },
    },
  );
  await queue.add(['a', 'b'], { stage: true, card: true, album: { id: 'old', name: 'Old' } });
  const first = queue.jobs()[0].id;
  await queue.add(['b', 'c'], { album: { id: 'new', name: 'New' } });
  const second = queue.jobs()[1].id;
  await queue.cancel(first, true);
  assert.deepEqual(calls, []);
  assert.equal(await queue.forget(first), false);
  await queue.connection('wifi');
  assert.deepEqual(calls.filter(([op]) => op === 'send').sort(), [
    ['send', 'b', first],
    ['send', 'c', second],
  ]);
  assert.deepEqual(calls.filter(([op]) => op === 'new').sort(), [
    ['new', 'b'],
    ['new', 'c'],
  ]);
  assert.ok(calls.findIndex(([op]) => op === 'discard') > calls.findIndex(([, path]) => path === 'b'));
  assert.equal(
    calls.some(([op]) => op === 'old'),
    false,
  );
  assert.equal(await queue.forget(first), true);
  assert.equal(await queue.forget(second), true);
});

test('a paused MediaStore original prevents releasing a copied folder on the same SD card', async () => {
  const folder = {
    id: 'folder',
    card: true,
    stage: true,
    volume: '1234-ABCD',
    items: [{ path: 'source:folder', copy: 'a'.repeat(40), status: 'queued' }],
  };
  const path = 'device:77:true:1';
  const camera = { id: 'camera', paused: true, items: [{ path, status: 'queued' }] };
  const safe = (origin, volume = '1234-ABCD') =>
    createUploadQueue(async () => 'uploaded', {
      external: true,
      jobs: [folder, { ...camera, files: { [path]: { name: 'camera.jpg', origin } } }],
    }).cardSafe(volume);
  assert.equal(safe({ card: true, volume: '1234-abcd' }), false);
  assert.equal(safe({ card: true, volume: '9876-FFFF' }), true);
  assert.equal(safe({ card: false }), true);
  assert.equal(safe({ card: true }), false);
  // A pre-upgrade MediaStore job has no volume evidence at all.
  assert.equal(safe(undefined), false);
  camera.items[0].status = 'uploaded';
  assert.equal(safe(undefined), true);
});

test('after permanent deletion an eligible original is free even while a sibling and album remain blocked', async () => {
  const files = {
    a: { name: 'A.jpg', checksum: 'a'.repeat(40) },
    b: { name: 'B.jpg', checksum: 'b'.repeat(40) },
    other: { name: 'A.jpg', checksum: 'a'.repeat(40) },
  };
  const upload = async (path) => {
    if (path === 'b') throw 'source';
    return { status: 'uploaded', assetId: 'deleted' };
  };
  const first = createUploadQueue(upload, {
    album: {
      add: async () => {
        throw 'forbidden';
      },
    },
  });
  await first.add(['a', 'b'], { files, album: { name: 'Past', id: 'past' } });
  const old = first.jobs()[0];
  assert.equal(old.album.error, 'forbidden');
  const current = createUploadQueue(upload, { jobs: [old], network: 'offline' });
  // The catalog has admitted A again. Its historical receipt isn't a live claim.
  const selected = [
    { path: 'other', ...files.other },
    { path: 'b', ...files.b },
  ];
  assert.equal(reservedUploads(current.jobs())('other', files.other.checksum), undefined);
  assert.equal(overlap(current.jobs(), selected).queued, 1);
  const accepted = await current.accept(['other', 'b'], { files, album: { id: 'next', name: 'Next' } });
  assert.equal(accepted.added, 1);
  assert.equal(accepted.queued, 1);
  assert.deepEqual(current.jobs()[0].items, old.items);
  assert.deepEqual(current.jobs()[0].further[0].paths, ['b']);
  assert.deepEqual(
    current.jobs()[1].items.map((item) => item.path),
    ['other'],
  );
});

test('forgetting an album creator never repeats its POST when an overlapping paused job resumes', async () => {
  for (const lost of [false, true]) {
    const saved = new Map(),
      writes = [];
    let creates = 0;
    const upload = async (path) => ({ status: 'uploaded', assetId: path });
    const options = {
      save: async (job) => saved.set(job.id, structuredClone(job)),
      remove: async (id) => saved.delete(id),
      album: {
        create: async () => {
          creates++;
          if (lost) throw 'offline';
          return 'shared';
        },
        add: async (album, id) => writes.push([album, id]),
      },
    };
    const first = createUploadQueue(upload, { ...options, network: 'offline' });
    await first.add(['x']);
    const [paused] = first.jobs();
    await first.pause(paused.id, true);
    await first.add(['x', 'y'], { album: { name: 'Family' } });
    await first.connection('wifi');
    const creator = first.jobs()[1];
    if (lost) await first.skipAlbum(creator.id, 0);
    assert.equal(await first.forget(creator.id), true);
    first.clear();
    const restarted = createUploadQueue(upload, { ...options, jobs: [...saved.values()] });
    await restarted.pause(paused.id, false);
    assert.equal(creates, 1);
    if (lost) assert.equal(restarted.jobs()[0].further[0].error, 'unconfirmed');
    else
      assert.deepEqual(writes, [
        ['shared', 'y'],
        ['shared', 'x'],
      ]);
  }
});
