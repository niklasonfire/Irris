const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend(offline) {
  const path = '/photos/local.jpg';
  const checksum = 'a'.repeat(40);
  const items = [
    { id: 'one', originalFileName: 'cloud.jpg', checksum, fileCreatedAt: '2026-01-01T10:00:00Z', version: '1' },
  ];
  const callbacks = new Map();
  const events = new Map();
  const canvas = document.createElement('canvas');
  let present = true;
  window.downloads = [];
  window.removeLocal = () => {
    present = false;
    events.get('library-folder-changed')({ payload: { path: '/photos' } });
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback(callback) {
      const id = callbacks.size + 1;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback() {},
    convertFileSrc: () => canvas.toDataURL(),
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return { serverUrl: 'https://immich.example.org' };
        case 'mobile_immich_connect':
          return { items, scope: 'photos', more: false, userName: 'test', version: '1', offline };
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: 'en' };
        case 'list_images_recursive':
          return present ? [{ path, modified: 1760000000 }] : [];
        case 'mobile_gallery_checksums':
          await new Promise((resolve) => setTimeout(resolve, 650));
          return { [path]: checksum };
        case 'plugin:event|listen':
          events.set(args.event, callbacks.get(args.handler));
          return args.handler;
        case 'update_thumbnail_queue':
          events.get('thumbnail-generated')({ payload: { path, thumbnailPath: '/thumb', previewPath: '/preview' } });
          return;
        case 'mobile_immich_thumbnail':
          window.downloads.push(args.assetId);
          if (offline) throw new Error('offline');
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

async function removeWhileViewing(t, offline) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(8000);
  await page.addInitScript(installBackend, offline);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const tile = page.locator('[data-remote="one"]');
  await tile.getByRole('button', { name: 'local.jpg' }).click();
  await page.getByAltText('local.jpg', { exact: true }).evaluate((image) => image.decode());
  assert.deepEqual(await page.evaluate(() => window.downloads), []);
  await page.evaluate(() => window.removeLocal());
  await page.getByRole('button', { name: 'cloud.jpg' }).waitFor({ state: 'attached' });
  return { page, tile };
}

test('one local tile opens without downloading and falls back to Immich when removed while viewing', async (t) => {
  const { page, tile } = await removeWhileViewing(t, false);
  await page.getByAltText('cloud.jpg', { exact: true }).evaluate((image) => image.decode());
  assert.equal(await tile.count(), 1);
  assert.equal(await page.getByRole('dialog').count(), 1);
});

test('offline removal keeps the already loaded preview visible', async (t) => {
  const { page } = await removeWhileViewing(t, true);
  await page
    .locator('[role="dialog"] img, dialog img')
    .first()
    .evaluate((image) => image.decode(), undefined, { timeout: 1000 });
});
