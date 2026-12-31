// Run with the app on Vite and Playwright's Chromium.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  let callback = 0;
  let wifi = false;
  const scope = sessionStorage.getItem('scope') || 'owner';
  window.changeWifi = (value) => {
    wifi = value;
    window.dispatchEvent(new Event('irris-network'));
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return { serverUrl: 'https://test.invalid', cached: null };
        case 'mobile_immich_connect':
          return { scope, offline: false, items: [], more: false, userName: scope };
        case 'load_settings':
          return { language: 'de' };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'mobile_immich_transfer_wifi':
          return wifi;
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'mobile_immich_upload_original': {
          const { path, mobile } = args;
          if (!wifi && !mobile) throw 'wifi';
          const checks = JSON.parse(sessionStorage.getItem('checks') || '[]');
          sessionStorage.setItem('checks', JSON.stringify([...checks, [args.scope, path]]));
          const existing = !!sessionStorage.getItem(path);
          if (!existing) {
            sessionStorage.setItem(path, 'received');
            // The server received the second original. Kill the client before confirmation.
            if (path === 'lost.jpg') return new Promise(() => {});
            if (path === 'failed.dng') throw 'invalid';
          }
          return { existing, photo: { id: path, originalFileName: path, version: '1' } };
        }
        default:
          return [];
      }
    },
  };
}

test('Transfers resumes after restart, isolates accounts and retries only missing confirmations', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const tap = (name) => page.getByRole('button', { name, exact: true }).tap();
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  const text = (name) => page.getByText(name, { exact: true }).filter({ visible: true }).first().waitFor();
  const list = async () => {
    await tap('Menü');
    await tap('Übertragungen');
  };
  const open = async () => {
    await list();
    await page.getByRole('button', { name: /DCIM/ }).tap();
  };
  await list();
  await text('Noch keine Übertragungen');
  await page.evaluate(async () => {
    const { openUploads } = await import('/src/mobile/useUploads.ts');
    const queue = await openUploads('owner', () => {});
    await queue.add(['a.jpg', 'lost.jpg', 'failed.dng', 'b.jpg'], { source: 'DCIM', card: true });
    queue.close();
  });
  await page.reload();
  await open();
  await text('Warten auf WLAN');
  await tap('Pausieren');
  await text('Pausiert');
  await back();
  await text('Übertragungen');
  await page.reload();
  await open();
  await page.evaluate(() => window.changeWifi(true));
  await text('Pausiert');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('checks')), null);
  await tap('Fortsetzen');
  await page.waitForFunction(() => sessionStorage.getItem('lost.jpg'));
  await page.evaluate(() => sessionStorage.setItem('scope', 'other'));
  await page.reload();
  await list();
  await text('Noch keine Übertragungen');
  await page.evaluate(() => sessionStorage.setItem('scope', 'owner'));
  await page.reload();
  await open();
  await page.evaluate(() => window.changeWifi(true));
  await text('Eine Bestätigung fehlt');
  await tap('Erneut versuchen');
  await text('Upload bestätigt');
  assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.getItem('checks'))), [
    ['owner', 'a.jpg'],
    ['owner', 'lost.jpg'],
    ['owner', 'lost.jpg'],
    ['owner', 'failed.dng'],
    ['owner', 'b.jpg'],
    ['owner', 'failed.dng'],
  ]);
  await tap('In Fotos ansehen');
  await page.getByRole('heading', { name: 'Fotos', exact: true }).waitFor();
});
