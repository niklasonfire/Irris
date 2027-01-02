import test from 'node:test';
import assert from 'node:assert/strict';
import { actionTarget, displayLocal, localOriginals, mergeGallery, offlineMatches } from '../src/mobile/gallery.ts';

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

test('reconnecting after a server deletion ignores historical matches, including same-account offline results', () => {
  const cached = { scope: 'account', matches: new Set([sync.checksum]) };
  const online = { scope: 'account', offline: false };
  const offline = { scope: 'account', offline: true };
  const gallery = (session, photos = []) =>
    mergeGallery([local], checksums, photos, new Map(), offlineMatches(session, cached));
  assert.equal(gallery(offline)[0].cloud, true);
  assert.equal(gallery(online)[0].cloud, false);
  assert.equal(gallery(online, [sync])[0].cloud, true);
  assert.equal(gallery({ scope: 'different', offline: true })[0].cloud, false);
  assert.equal(gallery(undefined)[0].cloud, false);
});

test('two unstacked Immich assets with identical bytes share a tile before and after a local copy arrives', () => {
  const duplicate = { ...sync, id: 'three', originalFileName: 'duplicate.jpg' };
  const photos = [sync, duplicate, remote];
  assert.deepEqual(sources(mergeGallery([], {}, photos)), [
    [undefined, 'two'],
    [undefined, 'one'],
  ]);
  assert.deepEqual(sources(mergeGallery([local], checksums, photos)), [
    [local.path, 'two'],
    [undefined, 'one'],
  ]);
});

test('gallery and viewer show the rendered stack cover until its exact local copy arrives', () => {
  const raw = { ...local, is_raw: true };
  const rendered = { ...local, path: '/device/cover.jpg' };
  const stack = { cover: remote, members: ['one', 'two'], checksums: [remote.checksum, sync.checksum] };
  const stacks = new Map(stack.members.map((id) => [id, stack]));
  const [before] = mergeGallery([raw], checksums, [sync], stacks);
  assert.equal(displayLocal(before), undefined);
  assert.equal(before.remote.id, 'one');
  const hashes = { ...checksums, [rendered.path]: remote.checksum };
  for (const files of [
    [raw, rendered],
    [rendered, raw],
  ]) {
    const rows = mergeGallery(files, hashes, [sync, remote], stacks);
    assert.equal(rows.length, 1);
    assert.equal(displayLocal(rows[0]), rendered);
  }
});

test('a local sidecar never replaces an unedited original or a virtual edit', () => {
  const edit = { ...local, is_edited: true, path: '/device/sidecar.jpg' };
  const copy = { ...edit, is_virtual_copy: true, path: edit.path + '?vc=1' };
  const hashes = { ...checksums, [edit.path]: sync.checksum, [copy.path]: sync.checksum };
  for (const files of [
    [edit, local, copy],
    [local, edit, copy],
  ]) {
    const rows = mergeGallery(files, hashes, [sync]);
    assert.deepEqual(sources(rows), [
      [local.path, 'two'],
      [edit.path, undefined],
      [copy.path, undefined],
    ]);
    assert.equal(rows[1].cloud, true);
    assert.equal(rows[2].cloud, false);
  }
});

test('late checksums switch gallery and viewer to local and a lost file restores the same cloud asset', () => {
  const unknown = mergeGallery([local], {}, [sync]);
  assert.equal(unknown.length, 2);
  assert.equal(displayLocal(unknown[0]), undefined);
  const [hit] = mergeGallery([local], checksums, [sync]);
  assert.equal(displayLocal(hit), local);
  for (const files of [[], [local], [{ ...local, is_offline: true }]]) {
    const rows = mergeGallery(files, checksums, [sync], new Map(), new Set(), new Set([local.path]));
    assert.equal(rows.length, 1);
    assert.equal(displayLocal(rows[0]), undefined);
    assert.equal(rows[0].remote, sync);
    assert.equal(rows[0].key, hit.key);
  }
});

test('viewer resolves individual stack members by original bytes, skipping edits and broken previews', () => {
  const virtual = { ...local, is_virtual_copy: true, path: local.path + '?vc=1' };
  const edited = { ...local, is_edited: true, path: '/edited' };
  const hashes = { ...checksums, [virtual.path]: remote.checksum, [edited.path]: remote.checksum };
  const files = [local, virtual, edited];
  const previews = localOriginals(files, hashes, new Set());
  assert.equal(previews.get(sync.checksum), local.path);
  assert.equal(previews.has(remote.checksum), false);
  assert.equal(localOriginals(files, hashes, new Set([local.path])).size, 0);
});

test('camera capture merges before hashing and after Android redacts EXIF, with local priority', () => {
  const shot = { ...local, path: 'device:12:1' };
  const camera = {
    name: 'IMG_20240103_000000.jpg',
    taken: Date.parse(remote.fileCreatedAt),
    width: 4000,
    height: 3000,
  };
  const cloud = { ...remote, originalFileName: camera.name, width: 3000, height: 4000 };
  const merge = (photos, hashes = {}, blocked = new Set(), devices = new Map([[shot.path, camera]])) =>
    mergeGallery([shot], hashes, photos, new Map(), new Set(), blocked, devices);
  for (const hashes of [{}, { [shot.path]: sync.checksum }]) {
    const rows = merge([cloud], hashes);
    assert.deepEqual(sources(rows), [[shot.path, cloud.id]]);
    assert.equal(displayLocal(rows[0]), shot);
  }
  assert.deepEqual(sources(merge([cloud], {}, new Set([shot.path]))), [[undefined, cloud.id]]);
  assert.equal(
    merge([cloud], { [shot.path]: sync.checksum }, new Set(), new Map([[shot.path, { ...camera, original: true }]]))
      .length,
    2,
  );
  assert.equal(merge([cloud, { ...cloud, id: 'other', checksum: sync.checksum }]).length, 3);
  assert.equal(merge([{ ...cloud, width: 100 }]).length, 2);
  assert.equal(merge([{ ...cloud, fileCreatedAt: '2024-01-03T00:00:01Z' }]).length, 2);
  assert.equal(
    merge(
      [cloud],
      {},
      new Set(),
      new Map([
        [shot.path, camera],
        ['device:13', camera],
      ]),
    ).length,
    2,
  );
  assert.deepEqual(sources(merge([cloud, sync], { [shot.path]: sync.checksum })), [
    [undefined, cloud.id],
    [shot.path, sync.id],
  ]);
});

test('Photos retains both folder identities and the import without collapsing the separate RAW', () => {
  const first = { path: 'device:12:1', modified: 100 };
  const second = { path: 'device:34:1', modified: 99 };
  const imported = { path: '/photos/shot.jpg', modified: 90 };
  const raw = { path: '/photos/shot.dng', modified: 100, is_raw: true };
  const hashes = { [first.path]: 'jpeg', [second.path]: 'jpeg', [imported.path]: 'jpeg', [raw.path]: 'raw' };
  const rows = mergeGallery([first, second, imported, raw], hashes, []);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.find((row) => row.local === first).copies, [first, second, imported]);
  assert.equal(mergeGallery([second], hashes, [])[0].local, second);
  assert.equal(mergeGallery([first, second], { ...hashes, [second.path]: 'new' }, []).length, 2);
});

test('catalog evidence outlives the displayed page and separates backup from the write target', () => {
  const own = { ...sync, owned: true, state: 'timeline' };
  const shared = { ...own, id: 'shared', owned: false };
  const second = { ...own, id: 'second' };
  const match = (copies, complete = false, page = []) =>
    mergeGallery([local], checksums, page, undefined, undefined, undefined, undefined, { complete, copies })[0].match;
  assert.equal(match([]).state, 'unchecked');
  assert.equal(match([], true).state, 'device-only');
  assert.equal(match([own]).state, 'tentative');
  assert.equal(match([own]).backedUp, true);
  assert.equal(match([own]).target, undefined);
  assert.equal(match([shared], true).backedUp, false);
  assert.equal(match([shared], true).blockedUpload, false);
  assert.equal(match([shared, own], true, [shared]).target.id, 'two');
  assert.equal(match([own, second], true).state, 'ambiguous');
  assert.equal(match([second, own], true, [second]).target, undefined);
  assert.equal(match([own], true).target.id, 'two');
});

test('archive and trash hide the device original until the last confirmed Immich deletion', () => {
  const archived = { ...sync, state: 'archive', owned: true, archived: true };
  const trashed = { ...archived, id: 'other', state: 'trash' };
  const merge = (copies, album = false) =>
    mergeGallery([local], checksums, [], undefined, undefined, undefined, undefined, { complete: true, copies }, album);
  for (const copies of [[archived, trashed], [trashed], [archived]]) {
    assert.equal(merge(copies).length, 0);
    const [item] = merge(copies, true);
    assert.equal(item.match.backedUp, copies.includes(archived));
    assert.equal(item.match.blockedUpload, true);
    assert.equal(item.local, local);
  }
  assert.equal(merge([])[0].match.state, 'device-only');
  assert.equal(merge([])[0].match.blockedUpload, false);
  assert.equal(
    mergeGallery([], {}, [], undefined, undefined, undefined, undefined, { complete: true, copies: [] }).length,
    0,
  );
});

test('each explicit archive or trash entry retains its own target despite identical checksums', () => {
  for (const state of ['archive', 'trash']) {
    const copies = ['a', 'b'].map((id) => ({ ...sync, state, id, owned: true }));
    const rows = mergeGallery(
      [],
      {},
      copies,
      undefined,
      undefined,
      undefined,
      undefined,
      { complete: true, copies, preferences: { [sync.checksum]: 'b' } },
      true,
      state,
    );
    assert.deepEqual(
      rows.map((row) => actionTarget(row)?.id),
      ['a', 'b'],
    );
  }
});
