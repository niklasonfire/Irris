// With Vite running and Playwright + Chromium installed, run node --test tests/browser/import.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const handlers = new Map();
  let indexed = [];
  let callback = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback(fn) {
      handlers.set(++callback, fn);
      return callback;
    },
    unregisterCallback(id) {
      handlers.delete(id);
    },
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return null;
        case 'load_settings':
          return { language: 'en' };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'plugin:event|listen':
          if (args.event === 'library-folder-changed') {
            window.folderChanged = () => handlers.get(args.handler)?.({ payload: { path: '/photos' } });
          }
          return args.handler;
        case 'list_images_recursive':
          // RapidRAW returns the previous index before its background verifier reports new files.
          if (!indexed.length) {
            window.finishScan = () => {
              indexed = [
                { path: '/photos/sunrise.jpg', modified: 1760000000 },
                { path: '/photos/mosaic.dng', modified: 1760000001 },
              ];
              window.folderChanged?.();
            };
          }
          return indexed;
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

test('previous imports appear when the library index finishes loading', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.waitForFunction(() => !!window.finishScan);
  await page.evaluate(() => window.finishScan());
  await button('sunrise.jpg').waitFor();
  await button('mosaic.dng').waitFor();
  assert.equal(await button('sunrise.jpg').count(), 1);
});

test('without an account, tabs and menu entries keep a path back to Photos', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await button('Search').tap();
  await button('Menu').tap();
  await page.getByText('Only on this device').waitFor();
  await back();
  const header = page.getByRole('heading', { level: 1 });
  assert.equal(await header.innerText(), 'Search');
  await button('Menu').tap();
  await button('Photo Upload').tap();
  await button('Open Settings').tap();
  assert.equal(await page.getByLabel('API Key').isVisible(), false);
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  await button('Continue').waitFor();
  await back();
  await page.getByRole('heading', { name: 'Settings', level: 1 }).waitFor();
  assert.equal(await page.getByLabel('API Key').count(), 0);
  await back();
  await page.getByRole('heading', { name: 'Photo Upload', level: 1 }).waitFor();
  await back();
  await page.getByRole('heading', { name: 'Search', level: 1 }).waitFor();
  await button('Menu').tap();
  await button('Transfers').tap();
  await page.getByText('No transfers yet').waitFor();
  await button('Photos').tap();
  assert.equal(await header.innerText(), 'Photos');
  assert.equal(await back(), false);
});
