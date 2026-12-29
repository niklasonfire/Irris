const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const canvas = document.createElement('canvas');
  const checksum = 'a'.repeat(40);
  window.access = 'limited';
  window.photos = [{ id: '1', name: 'camera.jpg', modified: 1760000000, version: '1' }];
  window.unsafe = [];
  window.previews = [];
  let callback = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      if (
        /import|upload/.test(command) ||
        (!command.startsWith('mobile_device_') && JSON.stringify(args)?.includes('device:'))
      )
        window.unsafe.push(command);
      switch (command) {
        case 'mobile_immich_profile':
          return { serverUrl: 'https://immich.example.org' };
        case 'mobile_immich_connect':
          return {
            scope: 'photos',
            more: false,
            offline: true,
            items: [
              {
                id: 'one',
                version: '1',
                originalFileName: 'cloud.jpg',
                checksum,
                fileCreatedAt: '2026-01-01T10:00:00Z',
              },
            ],
          };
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
          if (window.access === 'denied') throw Error('revoked');
          return {
            access: window.access,
            albums: { a: 'Camera', b: 'Screenshots' },
            photos: args.albums.includes('a') ? window.photos : [],
          };
        case 'mobile_device_checksums':
          if (window.slow) await new Promise((resolve) => setTimeout(resolve, 650));
          return { 1: checksum };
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
  await button('Device albums').click();
  await page.getByRole('checkbox', { name: 'Camera' }).check();
  await button('Device albums').click();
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
  await page.mouse.move(120, 300);
  await page.mouse.down();
  await page.mouse.move(240, 300);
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
