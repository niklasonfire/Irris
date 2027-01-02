const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const canvas = document.createElement('canvas');
  const checksum = 'a'.repeat(40);
  window.access = 'limited';
  window.photos = [{ id: '1', name: 'camera.jpg', modified: 1760000000, version: '1' }];
  window.unsafe = [];
  window.edits = [];
  window.documents = [];
  window.closedDocuments = [];
  window.previews = [];
  const callbacks = new Map();
  let thumbnailGenerated;
  let catalog;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback(handler) {
      const id = callbacks.size + 1;
      callbacks.set(id, handler);
      return id;
    },
    unregisterCallback() {},
    convertFileSrc: (path) => (path === '/edit-preview' ? canvas.toDataURL() : path),
    async invoke(command, args) {
      if (
        /import|upload/.test(command) ||
        (!command.startsWith('mobile_device_') &&
          !(command === 'mobile_open_document' && args.device) &&
          !(command === 'mobile_immich_open' && args.selection.local?.path?.startsWith('device:')) &&
          JSON.stringify(args)?.includes('device:'))
      )
        window.unsafe.push(command);
      switch (command) {
        case 'mobile_immich_profile':
          return window.signedOut ? null : { serverUrl: 'https://immich.example.org' };
        case 'plugin:event|listen':
          if (args.event === 'thumbnail-generated') thumbnailGenerated = callbacks.get(args.handler);
          return args.handler;
        case 'update_thumbnail_queue':
          if (window.catalog && args.paths.includes('/photos/edit.jpg'))
            thumbnailGenerated?.({
              payload: { path: '/photos/edit.jpg', thumbnailPath: '/edit-preview', previewPath: '/edit-preview' },
            });
          return;
        case 'mobile_immich_matches':
          return {
            complete: true,
            copies: catalog.items
              .filter((item) => args.checksums.includes(item.checksum) || args.names.includes(item.originalFileName))
              .map((item) => ({ ...item, owned: true, state: 'timeline' })),
          };
        case 'mobile_immich_connect':
          catalog = {
            sessionId: window.catalog ? 'current' : undefined,
            scope: 'photos',
            more: false,
            offline: !window.online,
            items: [
              ...(window.morePhotos ?? []),
              {
                id: 'one',
                version: '1',
                originalFileName: 'cloud.jpg',
                width: 4000,
                height: 3000,
                checksum,
                fileCreatedAt: '2026-01-01T10:00:00Z',
              },
            ],
          };
          return catalog;
        case 'mobile_immich_stacks':
          if (window.stacked)
            await new Promise((resolve) => {
              window.showStack = resolve;
            });
          return window.stacked
            ? [
                {
                  cover: { id: 'cover', version: '1', originalFileName: 'cover.jpg' },
                  members: ['cover', 'one'],
                  checksums: [checksum],
                },
              ]
            : [];
        case 'mobile_immich_stack':
          return {
            photos: [
              { id: 'cover', version: '1', originalFileName: 'cover.jpg' },
              { id: 'one', version: '1', originalFileName: 'cloud.jpg', checksum },
            ],
            snapshots: [],
          };
        case 'mobile_immich_favorite':
          if (args.favorite !== undefined) window.favorite = args;
          return !!window.favorite?.favorite;
        case 'mobile_immich_albums':
          return window.albums ?? [];
        case 'mobile_immich_open':
          window.edits.push([args.scope, args.selection.assetId]);
          return { path: '/photos/' + args.selection.assetId + '.jpg', assetId: args.selection.assetId };
        case 'mobile_open_document': {
          window.documents.push(args);
          if (window.access === 'denied') throw Error('revoked');
          if (window.holdDocument) await new Promise((resolve) => (window.finishDocument = resolve));
          const path = '/data/external-edits/key/camera.jpg';
          if (args.path !== path && (args.device !== 'device:1:1' || args.name !== 'camera.jpg') && (args.device !== 'device:2:1' || args.name !== 'redacted.jpg'))
            throw Error('unexpected document');
          return { path, token: 'working', linked: false, conflict: false };
        }
        case 'mobile_close_document':
          window.closedDocuments.push(args.token);
          return;
        case 'load_metadata':
          return { adjustments: JSON.parse(localStorage.getItem(args.path)) };
        case 'save_metadata_and_update_thumbnail':
          localStorage.setItem(args.path, JSON.stringify(args.adjustments));
          return;
        case 'calculate_auto_adjustments':
          return { exposure: 1 };
        case 'load_image':
          return { width: 300, height: 150, is_raw: false };
        case 'apply_adjustments':
        case 'mobile_immich_thumbnail':
          if (!args.preview) window.remoteTile = true;
          if (args.preview) window.previews.push(args.assetId);
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: 'en' };
        case 'list_images_recursive':
          return [{ path: '/photos/edit.jpg', modified: 1760000000, is_edited: true }];
        case 'mobile_gallery_checksums':
          return { '/photos/edit.jpg': checksum };
        case 'mobile_device_albums':
          if (window.holdAlbums) await new Promise((resolve) => (window.releaseAlbums = resolve));
          if (window.access === 'denied') return { access: 'denied', albums: {}, photos: [] };
          return {
            access: window.access,
            albums: {
              a: { title: 'Camera', count: window.photos.length, cover: window.photos[0] },
              ...(window.download && { b: { title: 'Downloads', count: 1, cover: window.download } }),
            },
            photos: [
              ...(args.albums.includes('a') ? window.photos.map((photo) => ({ ...photo, album: 'a' })) : []),
              ...(window.download && args.albums.includes('b') ? [{ ...window.download, album: 'b' }] : []),
            ],
          };
        case 'mobile_device_checksums':
          if (window.holdScan) await new Promise((resolve) => (window.finishScan = resolve));
          if (window.slow) await new Promise((resolve) => setTimeout(resolve, 650));
          return { 1: window.cameraChecksum ?? checksum };
        case 'generate_preview_for_path':
          if (args.path !== '/cache/camera.jpg') throw Error('unexpected source');
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer()), 'image/jpeg'));
        case 'mobile_device_sources':
          window.staged = args.paths;
          if (window.access === 'denied') throw Error('revoked');
          return { token: 'session', paths: ['/cache/camera.jpg'] };
        case 'mobile_device_release':
          window.released = args.token;
          return;
        case 'mobile_device_image':
          if (window.failure === 'tile') window.failedTile = true;
          if (window.failure === (args.preview ? 'preview' : 'tile')) throw Error('unavailable');
          if (args.preview) window.previews.push(args.id);
          return canvas.toDataURL('image/jpeg').split(',')[1];
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

test('device albums persist, reconcile on resume and open locally with limited permission', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.addInitScript(() => {
    window.slow = true;
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  assert.equal(await button('Device albums').count(), 0);
  await button('Library').click();
  await button('Camera').locator('img').waitFor();
  await button('All · On this device').click();
  await page.getByRole('switch', { name: 'Camera', checked: false }).click();
  await button('Photos').click();
  await button('camera.jpg').waitFor();
  await page.reload();
  await page.locator('[data-remote="one"]').getByRole('button', { name: 'camera.jpg' }).waitFor();
  assert.equal(await page.evaluate(() => !!window.remoteTile), false);
  await button('edit.jpg').waitFor();
  await button('camera.jpg')
    .locator('img')
    .evaluate((image) => image.decode());
  await button('camera.jpg').click();
  await page.getByAltText('camera.jpg', { exact: true }).evaluate((image) => image.decode());
  await page.getByRole('dialog').getByRole('button').first().click();
  await page.evaluate(() => {
    window.photos = [
      { id: '1', name: 'changed.jpg', modified: 1760000001, version: '2' },
      { id: '2', name: 'new.jpg', modified: 1760000002, version: '1' },
    ];
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await button('new.jpg').waitFor();
  await button('changed.jpg').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.evaluate(() => {
    window.photos.shift();
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await button('changed.jpg').waitFor({ state: 'detached' });
  await button('new.jpg').click();
  await page.evaluate(() => {
    window.access = 'denied';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await button('new.jpg').waitFor({ state: 'detached' });
  await button('edit.jpg').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
});

test('device preview is warmed from an adjacent local edit and reused on swipe', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.addInitScript(() => localStorage.setItem('irris-device-albums', '["a"]'));
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.locator('[data-remote="one"]').getByRole('button', { name: 'camera.jpg' }).waitFor();
  await page.getByRole('button', { name: 'edit.jpg' }).click();
  await page.getByRole('dialog').waitFor();
  assert.deepEqual(await page.evaluate(() => window.previews), ['1']);
  // A swipe starting just above the local action bar must also page to the next asset.
  const bar = await page.getByRole('dialog').locator('.bottom-bar').boundingBox();
  await page.mouse.move(120, bar.y - 8);
  await page.mouse.down();
  await page.mouse.move(240, bar.y - 8);
  await page.mouse.up();
  await page.getByAltText('camera.jpg', { exact: true }).evaluate((image) => image.decode());
  assert.deepEqual(await page.evaluate(() => window.previews), ['1']);
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
});

test('stack preview uses a matching device photo without downloading its remote preview', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.addInitScript(() => localStorage.setItem('irris-device-albums', '["a"]'));
  await page.addInitScript(() => {
    window.stacked = true;
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.locator('[data-remote="one"]').getByRole('button', { name: 'camera.jpg' }).waitFor();
  await page.evaluate(() => window.showStack());
  await page.locator('[data-remote="cover"] button').nth(1).click();
  await page.getByRole('dialog').getByRole('button', { name: 'cloud.jpg' }).click();
  await page.getByAltText('cloud.jpg', { exact: true }).evaluate((image) => image.decode());
  assert.deepEqual(await page.evaluate(() => window.previews), ['cover', '1']);
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
});

for (const failure of ['revoked', 'tile', 'preview']) {
  test('device match falls back to Immich on ' + failure, async (t) => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
    page.setDefaultTimeout(4000);
    await page.addInitScript(installBackend);
    await page.addInitScript((failure) => {
      localStorage.setItem('irris-device-albums', '["a"]');
      window.failure = failure;
    }, failure);
    await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
    if (failure === 'tile') {
      await page.waitForFunction(() => window.failedTile);
      await page.getByRole('button', { name: 'cloud.jpg' }).click();
    } else {
      await page.locator('[data-remote="one"]').getByRole('button', { name: 'camera.jpg' }).click();
      if (failure === 'revoked') {
        await page.getByAltText('camera.jpg').evaluate((image) => image.decode());
        await page.evaluate(() => {
          window.access = 'denied';
          document.dispatchEvent(new Event('visibilitychange'));
        });
      }
    }
    await page.getByAltText('cloud.jpg').evaluate((image) => image.decode());
    assert.deepEqual(await page.evaluate(() => window.unsafe), []);
  });
}

test('camera redaction, original permission and persisted hashes keep a single local-first tile', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 720 } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
  });
  await page.addInitScript(installBackend);
  await page.addInitScript(() => {
    // Defer wrapping until all init scripts have registered their mocks.
    document.addEventListener(
      'readystatechange',
      () => {
        const backend = window.__TAURI_INTERNALS__;
        const invoke = backend.invoke;
        backend.invoke = async (command, args) => {
          if (command === 'mobile_device_albums' && args.original) localStorage.setItem('original', 'yes');
          const original = !!localStorage.getItem('original');
          const result = await invoke(command, args);
          if (command === 'mobile_device_albums') {
            result.original = original;
            result.access = 'full';
            for (const photo of result.photos)
              Object.assign(photo, {
                original,
                version: String(original),
                name: 'cloud.jpg',
                taken: Date.parse('2026-01-01T10:00:00Z'),
                width: 4000,
                height: 3000,
              });
          }
          if (command === 'mobile_immich_connect') Object.assign(result.items[0], { width: 4000, height: 3000 });
          if (command === 'mobile_device_checksums') {
            localStorage.setItem('scans', String(Number(localStorage.getItem('scans')) + 1));
            if (!original) return { 1: 'b'.repeat(40) };
          }
          return result;
        };
      },
      { once: true },
    );
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const local = page.locator('[data-remote="one"] button img');
  await local.waitFor();
  await page.waitForFunction(() => localStorage.getItem('scans') === '1');
  assert.equal(await page.getByRole('button', { name: 'cloud.jpg' }).count(), 1);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'All · On this device' }).click();
  await page.getByRole('button', { name: /Allow originals/ }).click();
  await page.waitForFunction(() => localStorage.getItem('scans') === '2');
  await page.getByRole('button', { name: 'Photos', exact: true }).click();
  await local.waitFor();
  await page.evaluate(async () => {
    const db = await new Promise(
      (resolve) => (indexedDB.open('irris-device').onsuccess = (e) => resolve(e.target.result)),
    );
    await new Promise((resolve) => (db.transaction('hashes').objectStore('hashes').getAll().onsuccess = resolve));
    db.close();
  });
  await page.reload();
  await local.waitFor();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'All · On this device' }).click();
  await page.getByRole('switch', { name: 'Camera', checked: true }).waitFor();
  await page.getByRole('button', { name: 'Photos', exact: true }).click();
  assert.equal(await page.evaluate(() => localStorage.getItem('scans')), '2');
  assert.equal(await page.getByRole('button', { name: 'cloud.jpg' }).count(), 1);
});

async function cameraPage(t, width = 360) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  return page;
}

test('a device photo without an account edits a working copy and reopens its adjustments after restart', async (t) => {
  const page = await cameraPage(t);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    window.signedOut = true;
    window.holdDocument = true;
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  const path = '/data/external-edits/key/camera.jpg';
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('camera.jpg').click();
  await page.getByAltText('camera.jpg').evaluate((image) => image.decode());
  assert.deepEqual(await page.locator('.viewer-actions .bottom-bar button').allTextContents(), [
    'Favorite',
    'Rate',
    'Edit',
    'Album',
    'More',
  ]);
  for (const name of ['Favorite', 'Rate', 'Album']) assert.equal(await button(name).isDisabled(), true);
  await button('Edit Image').click();
  await editor
    .locator('img')
    .first()
    .evaluate((image) => image.decode());
  await button('Tools').click();
  await button('Auto Adjust').click();
  assert.deepEqual(await page.evaluate(() => window.documents), [{ device: 'device:1:1', name: 'camera.jpg' }]);
  await page.evaluate(() => window.finishDocument());
  await button('Confirm').click();
  await button('Export').click();
  await button('Export photo and .rrdata').waitFor();
  await button('Export locally').waitFor();
  await back();
  await button('Export photo and .rrdata').waitFor({ state: 'hidden' });
  await back();
  await button('Edit Image').waitFor();
  assert.equal(await page.evaluate((path) => JSON.parse(localStorage.getItem(path)).exposure, path), 1);
  assert.deepEqual(await page.evaluate(() => window.closedDocuments), ['working']);
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
  await page.reload();
  await button('Library').click();
  await button('Recently edited').click();
  await button('camera.jpg').click();
  await page.evaluate(() => (window.holdDocument = false));
  await button('Edit Image').click();
  await button('Tools').click();
  await button('Exposure').click();
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuenow'), '1');
  assert.deepEqual(await page.evaluate(() => window.documents), [{ path }]);
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
});

test('local Edit can be cancelled during the copy and cannot write to Immich or a revoked original', async (t) => {
  const page = await cameraPage(t, 320);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    window.cameraChecksum = 'c'.repeat(40);
    window.holdDocument = true;
    window.online = true;
    window.albums = [{ id: 'travel', albumName: 'Travel', editable: true, assetCount: 2 }];
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('camera.jpg').click();
  await button('Rate').click();
  await page.getByRole('dialog', { name: 'Only on device' }).waitFor();
  await back();
  await button('Album').click();
  await button('Travel').click();
  const consent = page.getByRole('dialog', { name: 'Add to album', exact: true });
  await consent.getByText('The photo will then be added to “Travel”.').waitFor();
  await consent.getByRole('button', { name: 'Upload 1 · assign all 1' }).waitFor();
  await consent.getByRole('button', { name: 'Cancel' }).click();
  await button('More').click();
  const more = page.getByRole('dialog', { name: 'More', exact: true });
  await more.getByRole('button', { name: 'Upload originals' }).waitFor();
  assert.equal(await more.getByRole('button', { name: /trash|reject|archive|merge/i }).count(), 0);
  await back();
  await button('Edit Image').click();
  await page.waitForFunction(() => window.finishDocument);
  await back();
  await button('Edit Image').waitFor();
  await page.evaluate(() => window.finishDocument());
  await page.waitForFunction(() => window.closedDocuments.length === 1);
  await page.evaluate(() => (window.access = 'denied'));
  await button('Edit Image').click();
  await page.getByRole('alert').filter({ hasText: 'Could not open photo' }).waitFor();
  await back();
  await page.getByAltText('camera.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.edits), []);
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
});

test('Edit opens the same Immich original with and without a checksum-matched camera photo', async (t) => {
  const page = await cameraPage(t, 375);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  for (const camera of [false, true]) {
    if (camera) {
      await page.evaluate(() => localStorage.setItem('irris-device-albums', '["a"]'));
      await page.reload();
    }
    const name = camera ? 'camera.jpg' : 'cloud.jpg';
    await page.locator('[data-remote="one"]').getByRole('button', { name }).click();
    await page.getByAltText(name).evaluate((image) => image.decode());
    assert.deepEqual(await page.evaluate(() => window.previews), [camera ? '1' : 'one']);
    await page.getByRole('button', { name: 'Edit Image' }).click();
    await page.getByRole('dialog', { name: 'Edit Image' }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.edits), [['photos', 'one']]);
    assert.deepEqual(await page.evaluate(() => window.unsafe), []);
  }
});

test('swiping to a redacted capture keeps Edit on the device until original bytes are verified', async (t) => {
  const page = await cameraPage(t);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    document.addEventListener(
      'readystatechange',
      () => {
        const taken = Date.parse('2026-01-02T10:00:00Z');
        window.photos.push(
          { id: '2', name: 'redacted.jpg', taken, modified: taken / 1000, version: '1', width: 4000, height: 3000 },
          { id: '3', name: 'unmatched.jpg', modified: taken / 1000 + 1, version: '1' },
        );
        const backend = window.__TAURI_INTERNALS__;
        const invoke = backend.invoke;
        backend.invoke = async (command, args) => {
          const result = await invoke(command, args);
          if (command === 'mobile_immich_connect')
            result.items.push({
              id: 'two',
              originalFileName: 'redacted.jpg',
              fileCreatedAt: new Date(taken).toISOString(),
              width: 4000,
              height: 3000,
              checksum: 'b'.repeat(40),
              version: '1',
            });
          if (command === 'mobile_device_checksums') result[2] = 'c'.repeat(40);
          return result;
        };
      },
      { once: true },
    );
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.locator('[data-remote="one"]').getByRole('button', { name: 'camera.jpg' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'redacted.jpg' }).count(), 1);
  await page.getByRole('button', { name: 'unmatched.jpg' }).click();
  await page.getByAltText('unmatched.jpg').evaluate((image) => image.decode());
  const edit = page.getByRole('button', { name: 'Edit Image' });
  assert.equal(await edit.isEnabled(), true);
  const localEdit = await edit.boundingBox();
  const localArea = await page.locator('.viewer-area:visible').first().boundingBox();
  await page.mouse.move(240, 300);
  await page.mouse.down();
  await page.mouse.move(120, 300);
  await page.mouse.up();
  await page.getByAltText('redacted.jpg').evaluate((image) => image.decode());
  assert.deepEqual(await edit.boundingBox(), localEdit);
  assert.deepEqual(await page.locator('.viewer-area:visible').first().boundingBox(), localArea);
  await edit.click();
  await page.getByRole('dialog', { name: 'Edit Image' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.edits), []);
  assert.deepEqual(await page.evaluate(() => window.documents), [{ device: 'device:2:1', name:'redacted.jpg' }]);
  assert.deepEqual(await page.evaluate(() => window.previews.sort()), ['1', '2', '3']);
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
});

test('Edit follows the confirmed Immich target when the checksum finishes in the viewer', async (t) => {
  const page = await cameraPage(t);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    window.holdScan = true;
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.getByRole('button', { name: 'camera.jpg' }).click();
  await page.getByAltText('camera.jpg').evaluate((image) => image.decode());
  await page.waitForFunction(() => !!window.finishScan);
  const edit = page.getByRole('button', { name: 'Edit Image' });
  await page.getByRole('dialog').getByText('On this device', { exact: true }).waitFor();
  assert.equal(await edit.isEnabled(), true);
  await page.evaluate(() => window.finishScan());
  await page.getByRole('button', { name: 'Review' }).waitFor();
  await edit.click();
  assert.deepEqual(await page.evaluate(() => window.edits), [['photos', 'one']]);
});

test('a late match never switches an open device editor to the Immich original', async (t) => {
  const page = await cameraPage(t);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    window.holdScan = true;
    window.holdDocument = true;
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('camera.jpg').click();
  await button('Edit Image').click();
  await page.waitForFunction(() => window.finishDocument && window.finishScan);
  await page.evaluate(() => window.finishScan());
  await page.locator('[data-remote="one"] [aria-label="camera.jpg"]').waitFor({ state: 'attached' });
  await page.evaluate(() => window.finishDocument());
  await page.getByRole('button', { name: 'Export', disabled: false }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.documents), [{ device: 'device:1:1', name: 'camera.jpg' }]);
  assert.deepEqual(await page.evaluate(() => window.edits), []);
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Review').waitFor();
  assert.deepEqual(await page.evaluate(() => window.closedDocuments), ['working']);
});

for (const original of [true, false]) {
  const scenario = original ? 'no matching original' : 'a different exact match after redaction';
  test('a provisional camera match keeps edits local until resolved with ' + scenario, async (t) => {
    const page = await cameraPage(t);
    await page.addInitScript((original) => {
      localStorage.setItem('irris-device-albums', '["a"]');
      window.catalog = true;
      window.online = true;
      window.holdScan = true;
      window.cameraChecksum = 'c'.repeat(40);
      if (!original)
        window.morePhotos = [
          {
            id: 'exact',
            originalFileName: 'other.jpg',
            version: '1',
            checksum: window.cameraChecksum,
            fileCreatedAt: '2025-01-01T10:00:00Z',
          },
        ];
      document.addEventListener(
        'readystatechange',
        () => {
          Object.assign(window.photos[0], {
            name: 'cloud.jpg',
            taken: Date.parse('2026-01-01T10:00:00Z'),
            width: 4000,
            height: 3000,
            original,
          });
        },
        { once: true },
      );
    }, original);
    await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
    await page.waitForFunction(() => !!window.finishScan);
    await page.locator('[data-remote="one"]').getByRole('button', { name: 'cloud.jpg' }).click();
    await page.getByAltText('cloud.jpg').evaluate((image) => image.decode());
    const edit = page.getByRole('button', { name: 'Edit Image' });
    assert.equal(await edit.isEnabled(), true);
    // Review keeps provisional device photos in the series without granting write access.
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('Review').click();
    assert.equal(await button('4 Stars').isDisabled(), true);
    assert.equal(await button('Favorite').isDisabled(), true);
    assert.equal(await edit.isEnabled(), true);
    await button('Done').click();
    assert.deepEqual(await page.evaluate(() => window.edits), []);
    await page.evaluate(() => window.finishScan());
    if (!original) {
      await page.getByRole('button', { name: 'Favorite', pressed: false }).waitFor();
      await edit.click();
      assert.deepEqual(await page.evaluate(() => window.edits), [['photos', 'exact']]);
      return;
    }
    await page.locator('[data-key="device:1:1"]').waitFor();
    await page.getByRole('dialog', { name: 'cloud.jpg' }).waitFor();
    assert.equal(await edit.isEnabled(), true);
    await button('Review').click();
    assert.equal(await button('4 Stars').isDisabled(), true);
    assert.equal(await button('Favorite').isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => window.edits), []);
  });
}

test('favorites use the matched Immich asset, never a local path or a device id', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.addInitScript(() => {
    window.online = true;
    window.catalog = true;
    localStorage.setItem('irris-device-albums', '["a"]');
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const camera = page.locator('[data-remote="one"]').getByRole('button', { name: 'camera.jpg' });
  await camera.waitFor();
  const favorite = page.getByRole('button', { name: 'Favorite', exact: true });
  await page.getByRole('button', { name: 'edit.jpg' }).click();
  await page.getByAltText('edit.jpg', { exact: true }).evaluate((image) => image.decode());
  await favorite.click();
  await page.getByText(/This action needs an identified Immich photo/).waitFor();
  assert.equal(await page.evaluate(() => window.favorite), undefined);
  await page.evaluate(() => window.__handleAndroidBack());
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await camera.click();
  await favorite.click();
  await page.getByRole('button', { name: 'Favorite', pressed: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.favorite), {
    scope: 'photos', assetId: 'one', favorite: true, previous: false, checksum: 'a'.repeat(40),
  });
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
});

test('device composition uses a temporary copy only for the open tool and handles revoked access', async (t) => {
  const page = await cameraPage(t);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    window.__TAURI_OS_PLUGIN_INTERNALS__ = { platform: 'android' };
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('camera.jpg').press('Shift+Space');
  await button('More').click();
  await button('Frame Editor').click();
  await page.getByRole('button', { name: 'Save Collage', disabled: false }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.staged), ['device:1:1']);
  await page.evaluate(() => window.__handleAndroidBack());
  await page.waitForFunction(() => window.released === 'session');
  await button('More').click();
  await page.evaluate(() => {
    window.access = 'denied';
  });
  await button('Frame Editor').click();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
});

test('a provisional device selection stays on the phone photo after its checksum disproves the match', async (t) => {
  const page = await cameraPage(t);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    window.holdScan = true;
    window.cameraChecksum = 'c'.repeat(40);
    document.addEventListener(
      'readystatechange',
      () => {
        Object.assign(window.photos[0], {
          name: 'cloud.jpg',
          taken: Date.parse('2026-01-01T10:00:00Z'),
          width: 4000,
          height: 3000,
          original: true,
        });
      },
      { once: true },
    );
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.waitForFunction(() => !!window.finishScan);
  const remote = page.locator('[data-remote="one"]');
  await remote.getByRole('button', { name: 'cloud.jpg' }).press('Shift+Space');
  await page.getByText('1 selected').waitFor();
  await page.evaluate(() => window.finishScan());
  const local = page.locator('[data-key="device:1:1"]');
  await local.getByRole('button', { pressed: true }).waitFor();
  await remote.getByRole('button', { pressed: false }).waitFor();
  await page.getByRole('button', { name: 'Favorite', exact: true }).click();
  await page.getByRole('dialog', { name: 'Only on device' }).waitFor();
  assert.equal(await page.evaluate(() => window.favorite), undefined);
});

test('hidden albums open in the shared grid without changing the saved Photos selection or removing Immich copies', async (t) => {
  const page = await cameraPage(t);
  await page.addInitScript(() => {
    window.access = 'full';
    window.online = true;
    window.morePhotos = [
      { id: 'other', originalFileName: 'other.jpg', version: '1', fileCreatedAt: '2026-01-02T10:00:00Z' },
    ];
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  const camera = page.getByRole('switch', { name: 'Camera' });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('cloud.jpg').waitFor();
  await button('Library').click();
  await button('Camera').click();
  await page.getByRole('heading', { name: 'Camera' }).waitFor();
  await button('camera.jpg').click();
  await button('Favorite').waitFor();
  assert.equal(await button('edit.jpg').count(), 0);
  assert.equal(await button('other.jpg').count(), 0);
  await back();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await button('camera.jpg').press('Shift+Space');
  await page.getByText('1 selected').waitFor();
  await back();
  await page.getByRole('heading', { name: 'Camera' }).waitFor();
  await back();
  await button('All · On this device').click();
  assert.equal(await camera.isChecked(), false);
  await camera.click();
  await button('Photos').click();
  await button('camera.jpg').waitFor();
  assert.equal(await button('cloud.jpg').count(), 0);

  await button('Menu').click();
  await button('Settings').click();
  await button('Manage visible albums').click();
  assert.equal(await camera.isChecked(), true);
  await camera.click();
  await button('Camera').click();
  await button('camera.jpg').waitFor();
  await back();
  await camera.waitFor();
  await back();
  await button('Manage visible albums').waitFor();
  await back();
  await button('cloud.jpg').waitFor();
  assert.equal(await button('camera.jpg').count(), 0);
  await page.reload();
  await button('cloud.jpg').waitFor();
  await button('Library').click();
  await button('All · On this device').click();
  assert.equal(await camera.isChecked(), false);
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
});

test('without an account, limited access controls album covers, counts, viewer and selection across resume', async (t) => {
  const page = await cameraPage(t, 320);
  await page.addInitScript(() => {
    window.signedOut = true;
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('Library').click();
  await button('Connect to Immich').click();
  await button('Manage visible albums').click();
  await page.getByText('Selected photos only').filter({ visible: true }).waitFor();
  await button('Camera').getByText('1 photo').waitFor();
  await button('Camera').click();
  await button('camera.jpg').click();
  await page.getByAltText('camera.jpg').waitFor();
  await page.evaluate(() => {
    window.photos = [
      { id: '2', name: 'next.jpg', version: '1', modified: 1760000001 },
      { id: '3', name: 'new.jpg', version: '1', modified: 1760000002 },
    ];
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await button('next.jpg').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await button('camera.jpg').count(), 0);
  await back();
  await button('Camera').getByText('2 photos').waitFor();
  await button('Camera').click();
  await button('new.jpg').press('Shift+Space');
  await page.getByText('1 selected').waitFor();
  await page.evaluate(() => {
    window.access = 'denied';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await button('Allow photo access').waitFor();
  assert.equal(await button('new.jpg').count(), 0);
  assert.equal(await page.getByText('1 selected').count(), 0);
  await back();
  assert.equal(await button('Camera').count(), 0);
  assert.equal(await page.getByRole('switch', { name: 'Camera' }).count(), 0);
  await back();
  await button('Manage visible albums').waitFor();
  await back();
  await button('Connect to Immich').waitFor();
});

test('an album cover is withheld until Android confirms access after a background permission change', async (t) => {
  const page = await cameraPage(t);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('Library').click();
  await button('Camera').locator('img').waitFor();
  await button('Photos').click();
  await page.evaluate(() => {
    window.access = 'denied';
    window.holdAlbums = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await button('Library').click();
  await page.waitForFunction(() => window.releaseAlbums);
  assert.equal(await button('Camera').count(), 0);
  await page.evaluate(() => window.releaseAlbums());
  await button('Allow photo access').waitFor();
  assert.equal(await button('Camera').count(), 0);
});

test('opening a hidden Downloads album isolates its viewer from Camera and preserves the Photos scroll position', async (t) => {
  const page = await cameraPage(t);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    window.download = { id: '90', name: 'download.jpg', modified: 1750000000, version: '1' };
    window.morePhotos = Array.from({ length: 60 }, (_, i) => ({
      id: 'item-' + i,
      originalFileName: 'other-' + i + '.jpg',
      version: '1',
      fileCreatedAt: '2025-01-02T10:00:00Z',
    }));
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('camera.jpg').waitFor();
  await page.mouse.move(150, 450);
  await page.mouse.wheel(0, 1000);
  const anchor = button('other-24.jpg');
  await anchor.waitFor();
  const before = await anchor.boundingBox();
  await button('Library').click();
  await button('Downloads').click();
  await button('download.jpg').click();
  await page.getByAltText('download.jpg').waitFor();
  assert.equal(await button('camera.jpg').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.previews), ['90']);
  await button('Close').click();
  await button('Back').click();
  await button('Photos').click();
  await anchor.waitFor();
  assert.deepEqual(await anchor.boundingBox(), before);
  assert.equal(await button('download.jpg').count(), 0);
});

test('a late match preserves the viewer framing and open More sheet at phone width', async (t) => {
  const page = await cameraPage(t, 320);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    window.holdScan = true;
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.getByRole('button', { name: 'camera.jpg' }).click();
  const image = page.getByAltText('camera.jpg', { exact: true });
  await image.evaluate((img) => img.decode());
  const fit = await image.boundingBox();
  await page.mouse.dblclick(160, 300);
  const zoom = await image.boundingBox();
  assert.equal(zoom.width, fit.width * 2);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.waitForFunction(() => !!window.finishScan);
  await page.evaluate(() => window.finishScan());
  await page.locator('[data-remote="one"] [aria-label="camera.jpg"]').waitFor({ state: 'attached' });
  assert.equal(await page.getByRole('dialog', { name: /More/ }).count(), 1);
  await page.evaluate(() => window.__handleAndroidBack());
  assert.deepEqual(await image.boundingBox(), zoom);
  await page.mouse.dblclick(160, 300);
  assert.deepEqual(await image.boundingBox(), fit);
  await page.mouse.move(160, 300);
  await page.mouse.down();
  await page.mouse.move(160, 200);
  await page.mouse.up();
  await page.getByRole('heading', { name: 'Photo info' }).waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  assert.deepEqual(await image.boundingBox(), fit);
});

test('a zoomed device photo survives rotation and only returns after Android revalidates access', async (t) => {
  const page = await cameraPage(t);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', '["a"]');
    window.signedOut = true;
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('camera.jpg').click();
  await button('Zoom In').click();
  await page.setViewportSize({ width: 720, height: 360 });
  await button('Reset Zoom').waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.getByAltText('camera.jpg').waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.getByAltText('camera.jpg').waitFor();
  await button('Reset Zoom').waitFor();
  await button('Edit Image').click();
  await button('Tools').click();
  await button('Auto Adjust').click();
  await page.evaluate(() => {
    window.access = 'denied';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.setViewportSize({ width: 360, height: 720 });
  await button('Confirm').click();
  await button('Export').waitFor();
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem('/data/external-edits/key/camera.jpg')).exposure),
    1,
  );
  assert.equal(await page.evaluate(() => window.documents.length), 1);
});

test('confirmed device edits keep a shared preview, original comparison and Immich project across restart', async (t) => {
  const page = await cameraPage(t,320);
  await page.addInitScript(() => {
    localStorage.setItem('irris-device-albums', localStorage.getItem('irris-device-albums') ?? '["a"]');
    window.addEventListener('DOMContentLoaded', () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (command,args) => {
        if (command === 'mobile_immich_open') window.opening = args.selection;
        return invoke(command,args);
      };
    });
  });
  const button = (name) => page.getByRole('button',{name,exact:true});
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.locator('[data-remote="one"]').getByRole('button', { name: 'camera.jpg' }).click();
  await button('Edit Image').click();
  await button('Tools').click();
  assert.equal(await page.evaluate(() => window.opening.local?.path), 'device:1:1');
  await button('Auto Adjust').click();
  await button('Confirm').click();
  await button('Export').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await page.getByRole('img',{name:'Edited'}).first().waitFor();
  await button('Zoom In').click();
  const after = await page.getByAltText('camera.jpg').boundingBox();
  await page.mouse.move(150,300);
  await page.mouse.down();
  const original = page.getByRole('img',{name:'Original',exact:true});
  await original.waitFor();
  assert.deepEqual(await original.boundingBox(), after);
  await page.mouse.up();
  await original.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.edits.length),1);
  await page.evaluate(() => localStorage.setItem('irris-device-albums','[]'));
  await page.reload();
  await button('cloud.jpg').click();
  await page.getByRole('img',{name:'Edited'}).first().waitFor();
  await button('Edit Image').click();
  await button('Tools').click();
  await button('Exposure').click();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('/photos/one.jpg')).exposure),1);
  assert.deepEqual(await page.evaluate(()=>window.edits), [['photos','one']]);
});

test('reviewing a mixed device album keeps the unrated next photo visible and editable', async (t) => {
  const page = await cameraPage(t,320);
  await page.addInitScript(() => {
    window.access = 'full';
    window.online = true;
    window.ratings = [];
    window.addEventListener('DOMContentLoaded', () => {
      window.photos.push({id:'2',name:'redacted.jpg',modified:1750000000,version:'1'});
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke=(cmd,args)=>{
        if (cmd==='mobile_immich_rating'){
          if(args.rating!==undefined) window.ratings.push([args.assetId,args.rating]);
          return Promise.resolve(args.rating??0);
        }
        return invoke(cmd,args);
      };
    });
  });
  const button = (name) => page.getByRole('button',{name,exact:true});
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('Library').click();
  await button('Camera').click();
  await page.locator('[data-remote="one"]:visible').getByRole('button',{name:'camera.jpg'}).click();
  await button('Review').click();
  const auto = page.getByRole('switch',{name:'Auto-advance'});
  await auto.click();
  await button('3 Stars').click();
  await button('3 Stars').and(page.locator('[aria-pressed=true]')).waitFor();
  await page.getByRole('dialog',{name:'camera.jpg'}).waitFor();
  await auto.click();
  await button('4 Stars').click();
  await page.getByRole('dialog',{name:'redacted.jpg'}).waitFor();
  assert.equal(await button('4 Stars').isDisabled(),true);
  assert.equal(await button('Edit Image').isEnabled(),true);
  assert.equal(await page.locator('.review-film button').count(),2);
  await page.locator('.review-film:visible').getByRole('button',{name:'camera.jpg'}).click();
  await page.getByRole('dialog',{name:'camera.jpg'}).waitFor();
  await page.locator('.review-film:visible').getByRole('button',{name:'redacted.jpg'}).click();
  await button('Done').click();
  await button('Review').waitFor();
  await button('Edit Image').click();
  await button('Tools').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.ratings),[['one',3],['one',4]]);
  assert.deepEqual(await page.evaluate(()=>window.documents),[{device:'device:2:1', name:'redacted.jpg'}]);
  assert.deepEqual(await page.evaluate(()=>window.unsafe),[]);
});

test('one offline edit, two upload entries and a native receipt keep one project and rate only its confirmed owner copy', async (t) => {
  const page = await cameraPage(t, 320);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom: 48 } });
  await page.addInitScript(() => {
    window.isTauri = true;
    localStorage.setItem('irris-device-albums', '["a"]');
    window.addEventListener('DOMContentLoaded', () => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const canvas = document.createElement('canvas');
      canvas.getContext('2d').fillRect(5, 5, 50, 80);
      const original = Uint8Array.from(atob(canvas.toDataURL('image/jpeg').split(',')[1]), (c) => c.charCodeAt(0));
      const digest = async () =>
        Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', original)), (b) =>
          b.toString(16).padStart(2, '0'),
        ).join('');
      window.readOriginal = () => Array.from(original);
      window.online = false;
      window.photos[0].volume = '1234-ABCD';
      window.jobs = [];
      window.scans = [];
      window.opens = [];
      window.ratings = [];
      window.sends = [];
      let revision = 0;
      let uploaded;
      let visible = [];
      window.complete = async () => {
        if (!window.online || window.jobs.length !== 1) throw Error('unexpected network or job');
        const job = window.jobs[0];
        const [item] = job.items;
        if (job.items.length !== 1 || item.path !== 'device:1:1' || job.files[item.path].checksum !== (await digest()))
          throw Error('wrong source bytes');
        window.sends.push(window.readOriginal());
        uploaded = {
          id: 'one',
          owned: true,
          version: '1',
          originalFileName: 'camera.jpg',
          checksum: await digest(),
          state: 'timeline',
          fileCreatedAt: '2026-01-01T10:00:00Z',
        };
        Object.assign(item, { status: 'uploaded', assetId: uploaded.id });
        revision++;
        window.dispatchEvent(new Event('irris-transfer-notice'));
      };
      window.__TAURI_INTERNALS__.invoke = async (command, args) => {
        switch (command) {
          case 'list_images_recursive':
            return [];
          case 'mobile_device_checksums':
            return { 1: await digest() };
          case 'mobile_device_image':
            return btoa(String.fromCharCode(...original));
          case 'mobile_immich_transfer_wifi':
            return true;
          case 'mobile_immich_connect':
            return { scope: 'photos', sessionId: 'session', offline: !window.online, items: visible, more: false };
          case 'mobile_immich_matches':
            return { complete: true, copies: visible };
          case 'mobile_immich_page':
            return { items: visible, more: false };
          case 'mobile_immich_scan':
            window.scans.push(args.scope);
            if (uploaded) visible = [uploaded];
            return false;
          case 'mobile_transfer_jobs': {
            if (args.scope !== 'photos') throw Error('unexpected account');
            const op = args.operation;
            if (op.changes) {
              if (op.revision !== revision) return { conflict: true };
              window.jobs = structuredClone(op.changes);
              revision++;
            }
            return { revision, jobs: op.changes || op.since === revision ? undefined : JSON.stringify(window.jobs) };
          }
          case 'mobile_immich_open': {
            window.opens.push(args.selection);
            const { local, assetId } = args.selection;
            if (assetId !== 'one' || !visible.length || local?.path !== 'device:1:1') throw Error('wrong project');
            const path = '/photos/one.jpg';
            if (local.project) localStorage.setItem(path, localStorage.getItem(local.project));
            return { path, assetId, adopted: !!local.project };
          }
          case 'mobile_immich_rating':
            if (args.rating !== undefined) window.ratings.push([args.scope, args.assetId, args.rating]);
            return args.rating ?? 0;
        }
        return invoke(command, args);
      };
    });
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  const proof = async (label) => {
    if (process.env.ALBUM_SCREENSHOTS)
      await page.screenshot({ path: process.env.ALBUM_SCREENSHOTS + '/upload-' + label + '.png' });
  };
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.addStyleTag({ content: 'html{font-size:20px!important}' });
  const before = await page.evaluate(() => window.readOriginal());
  await button('camera.jpg').click();
  await button('Zoom In').click();
  await page.getByAltText('camera.jpg').evaluate((image) => image.decode());
  const frame = await page.getByAltText('camera.jpg').evaluate((image) => image.style.transform);
  await button('Edit Image').click();
  await button('Tools').click();
  await button('Auto Adjust').click();
  await button('Confirm').click();
  await button('Export').waitFor();
  await back();
  await page.getByRole('img', { name: 'Edited' }).first().waitFor();
  assert.equal(await page.getByAltText('camera.jpg').evaluate((image) => image.style.transform), frame);
  await button('More').click();
  await button('Upload originals').click();
  await back();
  assert.deepEqual(await page.evaluate(() => window.jobs), []);
  assert.deepEqual(await page.evaluate(() => window.readOriginal()), before);
  await button('More').click();
  await button('Upload originals').click();
  await button('Upload originals').click();
  await page.getByText('1 new · 0 already queued').waitFor();
  await proof('viewer');
  const first = await page.evaluate(() => window.jobs[0].id);
  assert.deepEqual(await page.evaluate(() => window.jobs[0].files['device:1:1'].origin), { card: true, volume: '1234-ABCD' });
  await back();
  await page.getByRole('dialog', { name: 'camera.jpg' }).getByRole('button', { name: 'Zoom In' }).waitFor();
  assert.match(await page.getByAltText('camera.jpg').evaluate((image) => image.style.transform), /scale\(1\)$/);
  await back();
  await page.getByRole('dialog', { name: 'camera.jpg' }).waitFor({ state: 'detached' });
  await button('Library').click();
  await button('Camera').click();
  await button('camera.jpg').click();
  await button('More').click();
  await button('Upload originals').click();
  await button('Upload originals').click();
  await page.getByText('0 new · 1 already queued').waitFor();
  await page.getByRole('button', { name: /Transfer · This device · 1/ }).click();
  await button('All transfers').waitFor();
  await proof('existing');
  assert.deepEqual(await page.evaluate(() => window.jobs.map((job) => job.id)), [first]);
  await back();
  await page.evaluate(() => {
    window.online = true;
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(() => window.scans.length > 0);
  await button('Edit Image').waitFor();
  await page.evaluate(() => window.complete());
  await page.waitForFunction(() => window.opens.some((s) => s.linkOnly && s.local?.project));
  assert.deepEqual(await page.evaluate(() => window.sends), [before]);
  assert.equal(await page.evaluate(() => window.opens[0].local.project), '/data/external-edits/key/camera.jpg');
  await button('Edit Image').click();
  await button('Tools').click();
  await button('Exposure').click();
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuenow'), '1');
  await button('Confirm').click();
  await button('Export').waitFor();
  await back();
  await button('Rate').click();
  await proof('rating');
  await button('4 Stars').click();
  await page.waitForFunction(() => window.ratings.length > 0);
  assert.deepEqual(await page.evaluate(() => window.ratings), [['photos', 'one', 4]]);
  await back();
  await back();
  await button('Photos').click();
  await page.locator('[data-remote="one"]').getByRole('button', { name: 'camera.jpg' }).waitFor();
  assert.equal(await button('camera.jpg').count(), 1);
  assert.deepEqual(await page.evaluate(() => window.readOriginal()), before);
  assert.deepEqual(await page.evaluate(() => window.unsafe), []);
  assert.deepEqual(await page.evaluate(() => window.ratings), [['photos', 'one', 4]]);
});

for (const scenario of ['already redacted', 'revoked after opening confirmation', 'cancelled during recheck']) {
  test('album selection keeps the original unqueued when access is ' + scenario, async (t) => {
    const redacted = scenario === 'already redacted';
    const page = await cameraPage(t, 320);
    await page.addInitScript((redacted) => {
      localStorage.setItem('irris-device-albums', '["a"]');
      window.online = true;
      window.cameraChecksum = 'c'.repeat(40);
      window.albums = [{ id: 'travel', albumName: 'Travel', editable: true, assetCount: 2 }];
      window.checks = [];
      window.submitted = [];
      document.addEventListener('readystatechange', () => {
        Object.assign(window.photos[0], {
          version: String(!redacted) + ':3:1760000000:42',
          original: !redacted,
        });
        const backend = window.__TAURI_INTERNALS__;
        const invoke = backend.invoke;
        backend.invoke = (command, args) => {
          if (command === 'mobile_device_checksums') {
            window.checks.push(args.versions);
            if (window.revoked) return Promise.resolve({});
            if (window.delayCheck) return new Promise((resolve) => {
              window.finishCheck = () => resolve({ 1: window.cameraChecksum });
            });
          }
          if (['mobile_immich_upload_original', 'mobile_immich_membership', 'mobile_transfer_jobs'].includes(command))
            window.submitted.push(command);
          return invoke(command, args);
        };
      }, { once: true });
    }, redacted);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
    await page.waitForFunction(() => window.checks.length);
    await button('camera.jpg').press('Shift+Space');
    await button('Album').click();
    if (redacted) {
      await page.getByRole('dialog').getByText(/Allow originals with location metadata/).waitFor();
      assert.equal(await button('Travel').count(), 0);
      await page.evaluate(() => window.__handleAndroidBack());
    } else {
      await button('Travel').click();
      const confirm = button('Upload 1 · assign all 1');
      await confirm.waitFor();
      const cancel = scenario === 'cancelled during recheck';
      await page.evaluate((cancel) => { window.delayCheck = cancel; window.revoked = !cancel; }, cancel);
      await confirm.click();
      if (cancel) await page.waitForFunction(() => window.finishCheck);
      else await page.getByRole('dialog').getByRole('alert').filter({ hasText: /Allow originals/ }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.checks.at(-1)), ['true:3:1760000000:42']);
      assert.equal(await page.evaluate(() => window.checks.length), 2);
      await button('Cancel').click();
      if (cancel) await page.evaluate(async () => {
        window.finishCheck();
        await new Promise(requestAnimationFrame);
      });
    }
    await button('camera.jpg').and(page.locator('[aria-pressed=true]')).waitFor();
    assert.deepEqual(await page.evaluate(() => window.submitted), []);
    assert.deepEqual(await page.evaluate(() => window.unsafe), []);
  });
}
