import test from 'node:test';
import assert from 'node:assert/strict';
import { fillThumbnails } from '../src/mobile/idleThumbnails.ts';

test('idle fills newest first beyond 1000, skips local hits, stops on cancellation and resumes until full', async (t) => {
  const photos = Array.from({ length: 1200 }, (_, i) => ({ id: String(i), version: 'v1', checksum: String(i) }));
  const local = new Set(['51']);
  const disk = new Set(['3']);
  const downloads = [];

  global.window = {
    __TAURI_INTERNALS__: {
      async invoke(command, { page, scope }) {
        assert.equal(command, 'mobile_immich_page');
        assert.equal(scope, 'a');
        return { items: photos.slice((page - 1) * 48, page * 48), more: page * 48 < photos.length };
      },
    },
  };
  t.after(() => delete global.window);
  const acquire = (options, priority) => {
    const { assetId } = options;
    assert.deepEqual(options, { scope: 'a', assetId, version: 'v1' });
    assert.equal(priority, 'idle');
    assert.notEqual(assetId, '51');
    if (disk.size === 1040) return { promise: Promise.resolve(null) };
    if (!disk.has(assetId)) {
      disk.add(assetId);
      downloads.push(assetId);
    }
    return { promise: Promise.resolve(new Blob()) };
  };
  const wifi = new AbortController();
  const signal = wifi.signal;
  await fillThumbnails('a', local, signal, (options, priority) => {
    const result = acquire(options, priority);
    if (options.assetId === '320') queueMicrotask(() => wifi.abort());
    return result;
  });
  assert.equal(downloads.at(-1), '320');
  await fillThumbnails('a', local, new AbortController().signal, acquire);
  assert.deepEqual(
    downloads,
    photos
      .slice(0, 1041)
      .map((p) => p.id)
      .filter((id) => !['3', '51'].includes(id)),
  );
});

import { acquireThumbnail, hasThumbnail } from '../src/mobile/thumbnailQueue.ts';
import { setImmediate as tick } from 'node:timers/promises';

test('disk-only idle requests yield to visible work and never insert an empty image into memory', async (t) => {
  const calls = [];
  let finish;
  global.window = {
    __TAURI_INTERNALS__: {
      async invoke(command, { assetId, idle }) {
        calls.push([assetId, idle]);
        if (idle)
          return new Promise((resolve) => {
            finish = () => resolve(new ArrayBuffer(0));
          });
        return new ArrayBuffer(27);
      },
    },
  };
  t.after(() => delete global.window);
  const photo = { scope: 'test', assetId: 'idle', version: 'v1' };
  const idle = acquireThumbnail(photo, 'idle');
  const visible = acquireThumbnail({ ...photo, assetId: 'visible' });
  await tick();
  assert.deepEqual(calls, [
    ['visible', false],
    ['idle', true],
  ]);
  const promoted = acquireThumbnail(photo);
  finish();
  assert.equal((await promoted.promise).size, 27);
  assert.equal((await visible.promise).size, 27);
  assert.ok(await idle.promise);
  const other = { ...photo, assetId: 'other' };
  const last = acquireThumbnail(other, 'idle');
  await tick();
  finish();
  assert.ok(await last.promise);
  assert.equal(hasThumbnail(other), false);
});

test('one broken photo does not block older thumbnails, while network and budget errors pause the fill', async (t) => {
  t.after(() => delete global.window);
  for (const stop of ['paused', 'offline', 'full', 'storage']) {
    const requested = [];
    global.window = {
      __TAURI_INTERNALS__: {
        async invoke(command, { assetId }) {
          if (command === 'mobile_immich_page') {
            return { items: ['broken', 'older', 'stop', 'last'].map((id) => ({ id, version: 'v1' })), more: false };
          }
          requested.push(assetId);
          if (assetId === 'broken') throw 'missing';
          if (assetId === 'stop') throw stop;
          return new ArrayBuffer(0);
        },
      },
    };
    await fillThumbnails(stop, new Set(), new AbortController().signal, acquireThumbnail);
    assert.deepEqual(requested, stop === 'offline' ? ['broken', 'older', 'stop', 'stop'] : ['broken', 'older', 'stop']);
  }
});

test('after Wi-Fi returns a stale connection is retried once without skipping the rest of the page', async (t) => {
  const calls = [];
  global.window = {
    __TAURI_INTERNALS__: {
      async invoke(command, { assetId }) {
        if (command === 'mobile_immich_page')
          return { items: ['first', 'second'].map((id) => ({ id, version: 'v1' })), more: false };
        calls.push(assetId);
        if (calls.length === 1) throw 'offline';
        return new ArrayBuffer(0);
      },
    },
  };
  t.after(() => delete global.window);
  await fillThumbnails('reconnect', new Set(), new AbortController().signal, acquireThumbnail);
  assert.deepEqual(calls, ['first', 'first', 'second']);
});
