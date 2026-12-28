import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeGallery } from '../src/mobile/gallery.ts';

const local = { path: '/device/IMG.jpg', modified: 1704067200 };
const remote = {
  id: 'one',
  originalFileName: 'IMG.jpg',
  fileCreatedAt: '2024-01-03T00:00:00Z',
  checksum: 'a'.repeat(40),
};
const sync = { ...remote, id: 'two', originalFileName: 'renamed.jpg', checksum: 'b'.repeat(40) };
const checksums = { [local.path]: sync.checksum };
const sources = (rows) => rows.map(({ local, remote }) => [local?.path, remote?.id]);

test('same name stays separate, synchronized original opens locally once, also after reopening', () => {
  assert.deepEqual(sources(mergeGallery([local], checksums, [remote])), [
    [undefined, 'one'],
    [local.path, undefined],
  ]);
  for (const photos of [[remote, sync, sync], JSON.parse(JSON.stringify([remote, sync]))]) {
    assert.deepEqual(sources(mergeGallery([local], checksums, photos)), [
      [undefined, 'one'],
      [local.path, 'two'],
    ]);
  }
});

test('stack member matches its local original even if the timeline only contains the rendered cover', () => {
  const stack = { cover: remote, members: ['one', 'two'], checksums: [remote.checksum, sync.checksum] };
  const stacks = new Map(stack.members.map((id) => [id, stack]));
  assert.deepEqual(sources(mergeGallery([local], checksums, [remote], stacks)), [[local.path, 'one']]);
});

test('missing checksums and virtual copies never coalesce', () => {
  const copy = { ...local, path: local.path + '?vc=1', is_virtual_copy: true };
  assert.equal(mergeGallery([local], {}, [{ ...remote, checksum: null }]).length, 2);
  assert.equal(mergeGallery([local, copy], { ...checksums, [copy.path]: sync.checksum }, [sync]).length, 2);
});

test('confirmed matches survive reopening before an older page is loaded', () => {
  const cached = new Set([sync.checksum]);
  const [match] = mergeGallery([local], checksums, [], new Map(), cached);
  assert.equal(match.cloud, true);
  assert.equal(match.local.path, local.path);
  assert.equal(mergeGallery([local], checksums, [], new Map(), new Set())[0].cloud, false);
  assert.equal(mergeGallery([local], checksums, [sync], new Map(), cached).length, 1);
});

test('reimporting the same bytes under a new name does not add another tile or hide a virtual edit', () => {
  const reimport = { ...local, path: '/device/IMG (2).jpg' };
  const virtual = { ...local, path: '/device/IMG.jpg?vc=2', is_virtual_copy: true };
  const hashes = { ...checksums, [reimport.path]: sync.checksum };
  for (const photos of [[], [sync]]) {
    assert.deepEqual(sources(mergeGallery([local, reimport, virtual], hashes, photos)), [
      [local.path, photos[0]?.id],
      [virtual.path, undefined],
    ]);
  }
});
