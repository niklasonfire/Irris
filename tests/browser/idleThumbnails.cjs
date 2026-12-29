const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const offline = localStorage.offline === 'yes';
  const items = Array.from({ length: 1200 }, (_, i) => ({
    id: String(i),
    version: 'v1',
    originalFileName: i + '.jpg',
    fileCreatedAt: '2026-01-01T12:00:00Z',
  }));
  function page(number) {
    return { items: items.slice((number - 1) * 48, number * 48), more: number < 25 };
  }
  const timeline = { scope: 'a', offline, ...page(1) };
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
  const bytes = new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
  window.downloads = [];
  window.wifi = true;
  let callback = 0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return { serverUrl: 'https://example.org', cached: offline ? timeline : null };
        case 'mobile_immich_connect':
          return timeline;
        case 'mobile_immich_scan':
          return false;
        case 'mobile_immich_page':
          return page(args.page);
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: 'en' };
        case 'mobile_immich_idle_start':
          if (!window.wifi) window.paused = true;
          return window.wifi;
        case 'mobile_immich_thumbnail': {
          const key = 'cache:' + args.assetId;
          if (!localStorage[key]) {
            if (offline) throw Error('offline');
            if (args.idle) {
              if (args.assetId === '1090') {
                window.full = true;
                throw Error('full');
              }
              window.downloads.push(Number(args.assetId));
              if (args.assetId === '200') {
                window.wifi = false;
                window.dispatchEvent(new Event('irris-network'));
              }
            }
            localStorage[key] = 'yes';
          }
          return args.idle ? new ArrayBuffer(0) : bytes;
        }
        default:
          return [];
      }
    },
  };
}

test('idle Wi-Fi fill stops on cellular, resumes to quota and paints a previously unseen photo offline', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(15000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.waitForFunction(() => window.paused);
  assert.equal(await page.evaluate(() => window.downloads.at(-1)), 200);
  await page.evaluate(() => {
    window.wifi = true;
    window.dispatchEvent(new Event('irris-network'));
  });
  await page.waitForFunction(() => window.full);
  const downloads = await page.evaluate(() => window.downloads);
  assert.deepEqual(
    downloads.slice(-889),
    Array.from({ length: 889 }, (_, i) => 201 + i),
  );
  await page.evaluate(() => (localStorage.offline = 'yes'));
  await page.reload();
  assert.ok(downloads.includes(180));
  await page.getByRole('button', { name: '0.jpg', exact: true }).waitFor();
  await page.waitForFunction(() => {
    const grid = document.querySelector('div.touch-pan-y');
    const tile = document.querySelector('[data-remote="180"] canvas');
    if (!tile) {
      // Several pages can arrive in one frame. Jumping to the end can skip
      // the target's entire mounted window in the virtualized gallery.
      grid.scrollTop += grid.clientHeight;
      return false;
    }
    tile.scrollIntoView();
    return tile.getContext('2d').getImageData(0, 0, 1, 1).data[3];
  });
});
