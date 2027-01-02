import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { acquireThumbnail, clearThumbnailMemory, hasThumbnail } from '../src/mobile/thumbnailQueue.ts';

function backend(t) {
  clearThumbnailMemory();
  const started = [];
  const waiting = new Map();
  global.window = {
    __TAURI_INTERNALS__: {
      async invoke(command, { assetId, requestId }) {
        if (command === 'mobile_immich_cancel') return waiting.get(requestId)?.reject();
        assert.equal(command, 'mobile_immich_thumbnail');
        started.push(assetId);
        return new Promise((resolve, reject) => waiting.set(requestId, { resolve, reject })).finally(() =>
          waiting.delete(requestId),
        );
      },
    },
  };
  t.after(() => delete global.window);
  return { started, finish: (bytes = 10) => waiting.values().next().value.resolve(new ArrayBuffer(bytes)) };
}

const image = (assetId) => ({ scope: 'account', assetId, version: '1' });

test('four downloads at most, promoted and shared tiles survive a change of window', async (t) => {
  const { started, finish } = backend(t);
  const buffer = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => acquireThumbnail(image(id), 'ahead'));
  await tick();
  assert.deepEqual(started, ['a', 'b', 'c', 'd']);
  const visible = acquireThumbnail(image('f'));
  const shared = acquireThumbnail(image('b'));
  buffer[1].release();
  finish();
  await tick();
  assert.deepEqual(started, ['a', 'b', 'c', 'd', 'f']);
  for (const request of buffer) request.release();
  await tick();
  finish();
  await tick();
  finish();
  assert.equal((await shared.promise).size, 10);
  assert.equal((await visible.promise).size, 10);
  assert.equal(await buffer[4].promise, null);
  assert.deepEqual(started, ['a', 'b', 'c', 'd', 'f']);
});

test('the 16 MiB thumbnail cache evicts by bytes, preserves recent hits and clears under pressure', async (t) => {
  const { finish } = backend(t);
  const load = async (id, bytes) => {
    const request = acquireThumbnail(image(id));
    await tick();
    finish(bytes);
    await request.promise;
  };
  await load('first', 8 * 1024 ** 2);
  await load('second', 8 * 1024 ** 2);
  assert.ok(await acquireThumbnail(image('first')).promise);
  await load('third', 1);
  assert.equal(hasThumbnail(image('second')), false);
  assert.equal(hasThumbnail(image('first')), true);
  assert.equal(hasThumbnail(image('third')), true);
  clearThumbnailMemory();
  assert.equal(hasThumbnail(image('first')), false);
});

test('device and Immich previews share five slots without displacing gallery thumbnails', async (t) => {
  const { started, finish } = backend(t);
  const load = async (id, preview = true) => {
    const request = acquireThumbnail({ ...image(id), preview });
    await tick();
    finish();
    await request.promise;
  };
  await load('tile', false);
  for (const id of ['a', 'b', 'c', 'd', 'e']) await load(id);
  const invoke = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = (command, args) => {
    if (command !== 'mobile_device_image') return invoke(command, args);
    started.push('local:' + args.id);
    return 'AQID';
  };
  const device = { ...image('device'), preview: true, device: true };
  const ahead = acquireThumbnail(device, 'ahead');
  const current = acquireThumbnail(device);
  ahead.release();
  await tick();
  assert.equal(started.at(-1), 'local:device');
  assert.equal((await current.promise).size, 3);
  assert.equal((await acquireThumbnail(device).promise).size, 3);
  assert.equal(hasThumbnail(image('tile')), true);
  await load('a');
  assert.deepEqual(started, ['tile', 'a', 'b', 'c', 'd', 'e', 'local:device', 'a']);
});

test('visible photos and their adjacent previews take precedence over speculative and idle tiles', async (t) => {
  const { started, finish } = backend(t);
  const items = [
    acquireThumbnail(image('idle'), 'idle'),
    acquireThumbnail(image('behind'), 'behind'),
    acquireThumbnail(image('ahead'), 'ahead'),
    acquireThumbnail({ ...image('next'), preview: true }, 'neighbor'),
    acquireThumbnail(image('visible')),
  ];
  await tick();
  assert.deepEqual(started, ['visible', 'next', 'ahead', 'behind']);
  for (let i = 0; i < 5; i++) {
    finish();
    await tick();
  }
  await Promise.all(items.map((item) => item.promise));
  assert.equal(started.at(-1), 'idle');
});
