// With Vite running and Playwright + Chromium installed, run node --test tests/browser/import.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const handlers = new Map();
  const imported = [];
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
        case 'mobile_pick_photos':
          return ['sunrise.jpg', 'mosaic.dng'];
        case 'resolve_android_content_uri_name':
          return args.uriStr;
        case 'mobile_import_document': {
          const path = '/photos/' + args.name;
          imported.push({ path, modified: 1760000000 });
          return path;
        }
        case 'plugin:event|listen':
          if (args.event === 'library-folder-changed') {
            window.folderChanged = () => handlers.get(args.handler)?.({ payload: { path: '/photos' } });
          }
          return args.handler;
        case 'list_images_recursive':
          // RapidRAW returns the previous index before its background verifier reports new files.
          if (imported.length > indexed.length) {
            window.finishScan = () => {
              indexed = imported.slice();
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

test('new imports appear after the library index catches up without reopening the app', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Menu').tap();
  await button('Open photo').tap();
  await button('Import').click();
  await button('Close').click();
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
  await page.getByLabel('API Key').waitFor();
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
