import test from 'node:test';
import assert from 'node:assert/strict';
import { mockIPC } from '@tauri-apps/api/mocks';
import { pickUploadSource, sourceFiles } from '../src/mobile/uploadSource.ts';

globalThis.window = {};

test('an Android folder yields pages, keeping equal names in separate folders distinct', async () => {
  const source = { tree: 'content://provider/tree/card', name: 'DCIM', card: true };
  const photos = [
    { path: 'source:a', folder: 'a', name: 'one.JPG', size: 130 },
    { path: 'source:b', folder: 'b', name: 'one.JPG' },
  ];
  let page = 0;
  mockIPC((command, args) => {
    if (command === 'mobile_pick_upload_source') return source;
    assert.equal(command, 'mobile_upload_files');
    assert.equal(args.tree, source.tree);
    return { files: [photos[page++]], more: page < 2 };
  });
  const reader = sourceFiles(await pickUploadSource());
  assert.deepEqual((await reader.next()).value, [photos[0]]);
  assert.equal(page, 1);
  assert.deepEqual((await reader.next()).value, [photos[1]]);
  assert.equal((await reader.next()).done, true);
});

test('switching folders stops the open directory scan and cancellation does not start another scan', async () => {
  let scanning = false;
  mockIPC((command, args) => {
    if (command === 'mobile_pick_upload_source') return null;
    scanning = !args.close;
    return { files: [], more: true };
  });
  const reader = sourceFiles({ tree: 'content://provider/tree/card', name: 'DCIM', card: true });
  await reader.next();
  assert.ok(scanning);
  await reader.return();
  assert.equal(scanning, false);
  assert.equal(await pickUploadSource(), null);
});

test('source preflight checks each RAW and JPEG against local account evidence independently', async () => {
  const { checkSourceBatch } = await import('../src/mobile/uploadSource.ts');
  const files = ['DSC.RAW', 'DSC.JPG', 'partner.JPG', 'trash.JPG', 'uncertain.JPG'].map((name, index) => ({
    path: 'source:' + index,
    name,
    folder: 'DCIM',
  }));
  mockIPC((command, args) => {
    assert.equal(args.scope, 'owner');
    if (command === 'mobile_immich_check_source')
      return { checksum: args.path.slice(-1).repeat(40), existing: null, size: 20 };
    assert.equal(command, 'mobile_immich_matches');
    assert.equal(args.checksums.length, 5);
    return {
      complete: false,
      copies: [
        { checksum: '1'.repeat(40), state: 'timeline', owned: true },
        { checksum: '2'.repeat(40), state: 'shared', owned: false },
        { checksum: '3'.repeat(40), state: 'trash', owned: true },
      ],
    };
  });
  const result = await checkSourceBatch(files, 'owner', false);
  assert.deepEqual(
    result.map((file) => file.existing),
    [null, true, null, null, null],
  );
  assert.equal(result[3].blocked, true);
  assert.equal(result[2].blocked, false);
});
