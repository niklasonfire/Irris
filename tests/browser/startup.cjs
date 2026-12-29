const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend(mode) {
  const serverUrl = 'https://immich.example.org';
  const items = Array.from({ length: 48 }, (_, index) => ({
    id: String(index),
    originalFileName: 'cached-' + index + '.jpg',
    fileCreatedAt: '2026-01-01T10:00:00Z',
    width: 100,
    height: 75,
    version: '1',
    thumbhash: null,
  }));
  const cached = {
    serverUrl,
    items: mode === 'empty' ? [] : items,
    scope: 'first',
    more: false,
    userName: 'First',
    version: '1',
    offline: true,
  };
  const canvas = document.createElement('canvas');
  const thumbnail = new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
  let callback = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return localStorage.getItem('signedOut') ? null : { serverUrl, cached };
        case 'mobile_immich_logout':
          localStorage.setItem('signedOut', 'true');
          return;
        case 'list_images_recursive':
          return [{ path: '/photos/local.jpg', modified: 1794067200 }];
        case 'mobile_immich_connect':
          if (args.apiKey)
            return {
              ...cached,
              offline: false,
              scope: 'second',
              items: [{ ...items[0], originalFileName: 'second.jpg' }],
            };
          return new Promise((resolve) => {
            window.finishConnect = () =>
              resolve(
                mode === 'offline'
                  ? cached
                  : {
                      ...cached,
                      offline: false,
                      items: [{ ...items[0], id: 'new', originalFileName: 'new.jpg' }, ...items],
                    },
              );
          });
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: 'en' };
        case 'mobile_immich_thumbnail':
          return thumbnail;
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

async function start(t, mode) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(8000);
  await page.addInitScript(installBackend, mode);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.waitForFunction(() => !!window.finishConnect);
  return page;
}

test('cached photos scroll and open before the server replies', async (t) => {
  const page = await start(t, 'delayed');
  const photo = page.getByRole('button', { name: 'cached-15.jpg' });
  await photo.click();
  await page.getByAltText('cached-15.jpg').evaluate((image) => image.decode());
  await page.evaluate(() => window.__handleAndroidBack());
  await page.evaluate(() => window.finishConnect());
  await page.getByRole('button', { name: 'new.jpg' }).waitFor({ state: 'attached' });
  assert.equal(await photo.count(), 1);
});

test('offline startup keeps the saved photos and local imports', async (t) => {
  const page = await start(t, 'offline');
  await page.evaluate(() => window.finishConnect());
  await page.getByRole('button', { name: 'cached-0.jpg' }).waitFor();
  await page.getByRole('button', { name: 'local.jpg' }).waitFor();
});

test('empty cache leaves imports usable until the first response', async (t) => {
  const page = await start(t, 'empty');
  await page.getByRole('button', { name: 'local.jpg' }).waitFor();
  await page.evaluate(() => window.finishConnect());
  await page.getByRole('button', { name: 'new.jpg' }).waitFor();
});

test('switching accounts and signing out remove the previous account from Photos', async (t) => {
  const page = await start(t, 'offline');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.evaluate(() => window.finishConnect());
  await button('cached-0.jpg').waitFor();
  await button('Immich').click();
  await page.getByLabel('API Key').fill('other-account');
  await button('Test Connection · Save').click();
  await button('second.jpg').waitFor();
  assert.equal(await button('cached-0.jpg').count(), 0);
  await button('Immich').click();
  await button('Log Out').click();
  await button('local.jpg').waitFor();
  assert.equal(await button('second.jpg').count(), 0);
  await page.reload();
  await button('local.jpg').waitFor();
  assert.equal(await button('cached-0.jpg').count(), 0);
});
