// With Vite running and Playwright + Chromium installed, run node --test tests/browser/gallery.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const items = Array.from({ length: 90 }, (_, i) => ({
    id: String(i),
    originalFileName: i + '.jpg',
    fileCreatedAt: new Date(Date.UTC(2026, 0, 31 - Math.floor(i / 12))).toISOString(),
    width: 100,
    height: 100,
    version: '1',
    thumbhash: null,
  }));
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
  const thumbnail = new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
  window.requested = [];
  let callback = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return 'https://immich.example.org';
        case 'mobile_immich_connect':
          return { items, scope: 'photos', more: false, userName: 'test', version: '1', offline: false };
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: 'en' };
        case 'mobile_immich_thumbnail':
          window.requested.push(args.assetId);
          return thumbnail;
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

test('Photos paints nearby thumbnails beyond the screen and moves the buffer when scrolling', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const photo = (id) => page.getByRole('button', { name: id + '.jpg', exact: true });
  await photo(0).waitFor();
  const waitForBuffer = () =>
    page.waitForFunction(() => {
      const painted = [...document.querySelectorAll('button canvas')].filter(
        (tile) =>
          tile.getBoundingClientRect().top >= innerHeight && tile.getContext('2d').getImageData(0, 0, 1, 1).data[3],
      );
      return painted.length >= 3;
    });
  await waitForBuffer();
  const initial = await page.evaluate(() => window.requested.splice(0));
  assert(!initial.includes('45'));
  await photo(45).scrollIntoViewIfNeeded();
  await waitForBuffer();
  const next = await page.evaluate(() => window.requested);
  assert(!next.includes('89'));
  const first = await photo(next[0]).boundingBox();
  assert(first.y + first.height > 0 && first.y < page.viewportSize().height, 'load on-screen photos before the buffer');
  assert.equal(await photo(0).getByRole('img', { name: '0.jpg' }).count(), 0);
});
