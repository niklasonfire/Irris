import assert from 'node:assert/strict';
import test from 'node:test';
import { importPhotos } from '../src/mobile/photoImport.ts';

test('a failed copy does not interrupt a mixed JPEG and RAW import', async () => {
  const sources = ['one', 'two', 'three'];
  const progress = await Array.fromAsync(
    importPhotos(sources, {
      resolveName: async (uri) => (uri === 'three' ? 'image.NEF' : 'image.jpg'),
      copy: async ({ name, uri }) => {
        if (uri === 'two') throw new Error('read failed');
        return '/library/' + uri + '/' + name;
      },
    }),
  );
  assert.deepEqual(progress, [
    { index: 0, name: 'image.jpg', status: 'copying' },
    { index: 0, name: 'image.jpg', status: 'saved', path: '/library/one/image.jpg' },
    { index: 1, name: 'image.jpg', status: 'copying' },
    { index: 1, name: 'image.jpg', status: 'failed' },
    { index: 2, name: 'image.NEF', status: 'copying' },
    { index: 2, name: 'image.NEF', status: 'saved', path: '/library/three/image.NEF' },
  ]);
});

test('unreadable metadata is reported independently, and same-name originals retain distinct destinations', async () => {
  const sources = ['A', 'missing', 'B'];
  const progress = await Array.fromAsync(
    importPhotos(sources, {
      resolveName: async (uri) => {
        if (uri === 'missing') throw new Error('no cursor');
        return 'DSC001.ARW';
      },
      copy: async ({ name, uri }) => '/library/' + uri + '/' + name,
    }),
  );
  assert.deepEqual(
    progress.filter((item) => item.status !== 'copying'),
    [
      { index: 0, name: 'DSC001.ARW', status: 'saved', path: '/library/A/DSC001.ARW' },
      { index: 1, name: '', status: 'failed' },
      { index: 2, name: 'DSC001.ARW', status: 'saved', path: '/library/B/DSC001.ARW' },
    ],
  );
});
