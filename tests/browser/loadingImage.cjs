const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const photo = {
    id: 'a',
    originalFileName: 'a.jpg',
    width: 100,
    height: 75,
    fileCreatedAt: '2026-01-01T10:00:00Z',
    version: '1',
  };
  let callback = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'load_settings':
          return { language: 'de' };
        case 'mobile_immich_profile':
          return { serverUrl: 'https://immich.example.org', cached: null };
        case 'mobile_immich_connect':
          return { items: [photo], scope: 'photos', more: false, userName: 'test', version: '1' };
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'mobile_immich_thumbnail': {
          const canvas = document.createElement('canvas');
          canvas.width = photo.width;
          canvas.height = photo.height;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, 100, 75);
          ctx.fillStyle = 'black';
          ctx.fillRect(0, 0, 50, 75);
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
        }
        case 'mobile_immich_open':
          window.report = args.progress.onmessage;
          return new Promise(() => {});
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

test('loading animation selection survives restart', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  for (const name of ['Fokus', 'Nur Fortschritt']) {
    await button('Immich').tap();
    await page.getByRole('heading', { name: 'Ladeanimation' }).waitFor();
    await button(name).tap();
    await page.reload();
    await button('Immich').tap();
    assert.equal(await button(name).getAttribute('aria-pressed'), 'true');
    await button('Immich').tap();
    await button('a.jpg').tap();
    const preview = page.getByAltText('a.jpg');
    await preview.evaluate((img) => img.decode());
    await button('Bild bearbeiten').tap();
    await page.waitForFunction(() => !!window.report);
    const editor = page.getByRole('dialog', { name: 'Bild bearbeiten' });
    const image = editor.locator('img').first();
    await image.evaluate((img) => img.decode());
    await editor.getByRole('navigation').waitFor();
    const bounds = await image.boundingBox();
    let previousBlur = Infinity;
    for (const percent of [20, 75]) {
      await page.evaluate((p) => window.report(p), percent);
      await editor
        .getByRole('status')
        .filter({ hasText: new RegExp(percent + ' *%') })
        .first()
        .waitFor();
      assert.deepEqual(await image.boundingBox(), bounds);
      const filter = await image.evaluate((img) => getComputedStyle(img).filter);
      if (name === 'Fokus') {
        assert.match(filter, /^blur/);
        const blur = Number.parseFloat(filter.slice(5));
        assert.ok(blur > 0 && blur < previousBlur);
        previousBlur = blur;
      } else {
        assert.equal(filter, 'none');
      }
    }
    await page.evaluate(() => window.report(100));
    await editor.getByRole('status').filter({ hasNotText: '%' }).waitFor();
    assert.equal(await image.evaluate((img) => getComputedStyle(img).filter), 'none');
    await page.reload();
  }
});
