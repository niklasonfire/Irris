const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const canvas = document.createElement('canvas');
  const checksum = 'a'.repeat(40);
  window.access = 'limited';
  window.photos = [{ id: '1', name: 'camera.jpg', modified: 1760000000, version: '1' }];
  window.unsafe = [];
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
            items: [{ id: 'one', originalFileName: 'cloud.jpg', checksum, fileCreatedAt: '2026-01-01T10:00:00Z' }],
          };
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
          return { 1: checksum };
        case 'mobile_device_image':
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
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Device albums').click();
  await page.getByRole('checkbox', { name: 'Camera' }).check();
  await button('Device albums').click();
  await button('camera.jpg').waitFor();
  await page.reload();
  await page.locator('[data-remote="one"]').getByRole('button', { name: 'camera.jpg' }).waitFor();
  await button('edit.jpg').waitFor();
  await button('camera.jpg')
    .locator('img')
    .evaluate((image) => image.decode());
  await button('camera.jpg').click();
  await page.getByAltText('camera.jpg', { exact: true }).evaluate((image) => image.decode());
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
