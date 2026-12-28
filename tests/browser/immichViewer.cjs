// With Vite running and Playwright + Chromium installed, run node --test tests/browser/immichViewer.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const items = ['a', 'b', 'c'].map((id) => ({
    id,
    originalFileName: id + '.jpg',
    fileCreatedAt: '2026-01-01T10:00:00Z',
    width: 100,
    height: 100,
    version: '1',
    thumbhash: null,
  }));
  window.pending = [];
  window.actions = [];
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
        case 'mobile_immich_thumbnail': {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 100;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = { a: 'red', b: 'green', c: 'blue' }[args.assetId];
          ctx.fillRect(0, 0, 100, 100);
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
        }
        case 'mobile_immich_pin_status':
          return new Promise((resolve, reject) => window.pending.push({ id: args.photo.id, resolve, reject }));
        case 'mobile_immich_unpin':
        case 'mobile_immich_prepare_pin':
        case 'mobile_immich_open':
          window.actions.push([command, args.assetId ?? args.selection.assetId]);
          throw 'offline';
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

test('Immich preview keeps Edit and cloud targets stable through slow, reversed and failed pin lookups', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 320, height: 640 },
    locale: 'en-US',
    hasTouch: true,
    isMobile: true,
  });
  page.setDefaultTimeout(10000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.getByRole('button', { name: 'a.jpg' }).tap();
  const dialog = page.getByRole('dialog');
  const edit = dialog.getByRole('button', { name: 'Edit Image' });
  const cloud = dialog.getByRole('button', { name: 'Make available offline' });
  const resolve = async (id, value) => {
    await page.waitForFunction((id) => window.pending.some((p) => p.id === id), id);
    await page.evaluate(
      ([id, value]) => {
        for (const p of window.pending.filter((p) => p.id === id)) {
          if (value === 'failure') p.reject('offline');
          else p.resolve(value);
        }
        window.pending = window.pending.filter((p) => p.id !== id);
      },
      [id, value],
    );
  };
  await resolve('a', null);
  await cloud.waitFor();
  const rect = await edit.boundingBox();
  await page.evaluate(() => {
    window.framesSeen = [];
    function sample() {
      const dialog = document.querySelector('dialog[open]');
      const buttons = [...dialog.querySelectorAll('button')];
      const edit = buttons.find((b) => b.textContent === 'Edit Image');
      const cloud = edit?.previousElementSibling;
      if (!edit) {
        window.framesSeen.push(null);
        return;
      }
      const { x, y, width, height } = edit.getBoundingClientRect();
      window.framesSeen.push({
        x,
        y,
        width,
        height,
        cloud: !!cloud && cloud.offsetWidth >= 48 && cloud.offsetHeight >= 48 && !!cloud.querySelector('svg'),
      });
      requestAnimationFrame(sample);
    }
    sample();
  });
  const session = await page.context().newCDPSession(page);
  async function swipe(direction, id) {
    for (const [type, x] of [
      ['touchStart', 160],
      ['touchMove', 160 - direction * 95],
      ['touchEnd', null],
    ]) {
      await session.send('Input.dispatchTouchEvent', { type, touchPoints: x === null ? [] : [{ x, y: 280 }] });
    }
    await page.getByRole('dialog', { name: id + '.jpg' }).waitFor();
    await page.waitForFunction((id) => window.pending.some((p) => p.id === id), id);
  }
  await swipe(1, 'b');
  assert.deepEqual(await edit.boundingBox(), rect);
  assert(await dialog.locator('button[aria-busy=true]').isDisabled());
  await swipe(1, 'c');
  await swipe(-1, 'b');
  await resolve('b', []);
  await dialog.getByRole('button', { pressed: true }).waitFor();
  await resolve('c', null);
  await page.waitForFunction(() => document.querySelector('dialog[open] img[alt="b.jpg"]')?.naturalWidth === 100);
  const pixel = await dialog.locator('img[alt="b.jpg"]').evaluate((image) => {
    const context = document.createElement('canvas').getContext('2d');
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  });
  assert.deepEqual(pixel, [0, 128, 0, 255]);
  assert(await dialog.getByRole('button', { pressed: true }).isEnabled());
  await swipe(1, 'c');
  await resolve('c', 'failure');
  await dialog.getByRole('alert').waitFor();
  assert(await dialog.locator('button[aria-busy=false]').isDisabled());
  await swipe(-1, 'b');
  await resolve('b', []);
  await dialog.getByRole('button', { pressed: true }).waitFor();
  const frames = await page.evaluate(() => window.framesSeen);
  assert(frames.length > 5);
  for (const frame of frames) assert.deepEqual(frame, { ...rect, cloud: true });
  await dialog.getByRole('button', { pressed: true }).click();
  assert.deepEqual(await page.evaluate(() => window.actions), [['mobile_immich_unpin', 'b']]);
});
