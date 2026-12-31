const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { center, longPress } = require('./selectionGesture.cjs');

function provider() {
  const files = ['gleich.JPG', 'gleich.JPG', 'zweite.ARW', 'letzte.DNG'].map((name, i) => ({
    name,
    folder: 'DCIM/' + i,
    path: 'source:' + i,
    size: (i + 1) * 1024 * 1024,
  }));
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
  const bytes = new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
  let handler = 0;
  window.calls = [];
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++handler,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return { serverUrl: 'https://test.invalid', cached: null };
        case 'mobile_immich_connect':
          return { scope: 'owner', userName: 'Ada', items: [], offline: false, more: false };
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'load_settings':
          return { language: 'de' };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'mobile_immich_transfer_wifi':
          return true;
        case 'mobile_pick_upload_source':
          return window.cancel ? null : { tree: 'content://external/card', name: 'DCIM', card: true };
        case 'mobile_upload_files':
          return { files: args.next ? files.slice(2) : files.slice(0, 2), more: !args.next };
        case 'mobile_source_thumbnail':
          return canvas.toDataURL('image/jpeg').split(',')[1];
        case 'mobile_import_document':
          window.calls.push('import');
          break;
        case 'mobile_immich_upload_original': {
          const index = files.findIndex((file) => file.path === args.path);
          window.calls.push(args.path);
          const photo = {
            id: String(index),
            originalFileName: files[index].name,
            version: '1',
            fileCreatedAt: '2026-03-01T10:00:00Z',
          };
          return { photo, existing: index === 1 };
        }
        case 'mobile_immich_thumbnail':
          return bytes;
        default:
          return [];
      }
    },
  };
}

test('direct card upload preserves selection until start, handles equal names and reopens the confirmed Immich asset', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await page.getByText('4 Dateien ausgewählt · 10 MB').waitFor();
  await longPress(page, button('gleich.JPG').first(), async (move) => move(await center(button('gleich.JPG').last())));
  await page.getByText('2 Dateien ausgewählt · 7 MB').waitFor();
  await button('gleich.JPG').first().tap();
  await button('gleich.JPG').last().tap();
  await button('letzte.DNG').tap();
  await button('Weiter').tap();
  await page.getByText('Direkt von der SD-Karte').waitFor();
  await back();
  await page.getByText('3 Dateien ausgewählt · 6 MB').waitFor();
  await page.evaluate(() => {
    window.cancel = true;
  });
  await page.getByRole('button', { name: /DCIM/ }).tap();
  await page.getByText('3 Dateien ausgewählt · 6 MB').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await button('Weiter').tap();
  await button('3 Dateien hochladen').tap();
  await page.getByText('Upload bestätigt', { exact: true }).filter({ visible: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['source:0', 'source:1', 'source:2']);
  await button('In Fotos ansehen').tap();
  assert.equal(await button('gleich.JPG').count(), 2);
  await button('zweite.ARW').tap();
  await page.locator('dialog img[alt="zweite.ARW"]').waitFor();
});
