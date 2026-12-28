// With Vite running and Playwright + Chromium installed, run node --test tests/browser/editor.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

// Only replace Android IPC. The real gallery, editor, tools and gesture handlers run in the browser.
function installBackend({ width, height }) {
  let callback = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    convertFileSrc: (s) => s,
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return null;
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'list_images_recursive':
          return [{ path: '/photos/sample.NEF', modified: 1760000000 }];
        case 'load_settings':
          return { language: 'en' };
        case 'mobile_document_status':
          return false;
        case 'load_metadata':
          return { adjustments: null };
        case 'get_default_adjustments':
          return { adjustments: {}, camera: null, source: 'factory' };
        case 'load_image':
          return {
            width,
            height,
            is_raw: true,
            as_shot_white_balance: { temperature: 5200, tint: 0 },
            has_camera_match: true,
            is_embedded_preview: false,
          };
        case 'apply_adjustments': {
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = args.original ? 'gray' : 'silver';
          ctx.fillRect(0, 0, width, height);
          const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg'));
          return args.isInteractive ? new Blob([new ArrayBuffer(24), jpeg]).arrayBuffer() : jpeg.arrayBuffer();
        }
        case 'plugin:event|listen':
          return args.handler;
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

async function openLight(t, viewport, photo, scale) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(10000);
  await page.addInitScript(installBackend, photo);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('sample.NEF').waitFor();
  await page.evaluate((scale) => {
    document.documentElement.style.fontSize = scale * 100 + '%';
  }, scale);
  await button('sample.NEF').click();
  await button('Edit Image').click();
  await button('Tools').click();
  await button('Exposure').click();
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  const slider = editor.getByRole('slider');
  await slider.waitFor();
  const image = editor.locator('img').first();
  await image.evaluate((img) => img.decode());
  return { page, button, editor, slider, image };
}

test('Light gives the photo the space above the controls and restores the normal view on cancel', async (t) => {
  const { page, button, editor, slider, image } = await openLight(
    t,
    { width: 320, height: 640 },
    { width: 300, height: 600 },
    1.5,
  );
  const settle = () =>
    page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await settle();
  const photo = await image.boundingBox();
  const header = await editor.locator('header').boundingBox();
  const controls = await button('Exposure').boundingBox();
  assert.ok(photo.y >= header.y + header.height + 12);
  assert.ok(photo.y + photo.height <= controls.y - 12);
  assert.ok(640 - controls.y <= 152);
  assert.equal(2 * photo.x + photo.width, 320);
  assert.equal(photo.height, photo.width * 2);
  await button('Options').click();
  await editor.getByRole('switch').last().click();
  await button('Options').click();
  await settle();
  assert.deepEqual(await image.boundingBox(), photo);
  await page.mouse.move(160, 150);
  await page.mouse.down();
  const original = editor.locator('img').nth(1);
  await original.waitFor();
  assert.deepEqual(await original.boundingBox(), photo);
  await page.mouse.up();
  await editor.getByText('0.00 EV', { exact: true }).click();
  const entry = page.getByRole('textbox');
  await entry.fill('0,35');
  await entry.press('Enter');
  assert.equal(await slider.getAttribute('aria-valuenow'), '0.35');
  await slider.dblclick();
  assert.equal(await slider.getAttribute('aria-valuenow'), '0');
  await button('Cancel').click();
  await slider.waitFor({ state: 'hidden' });
  await settle();
  const normal = await image.boundingBox();
  const nav = await editor.locator('nav').boundingBox();
  assert.ok(Math.abs(2 * normal.y + normal.height - (header.y + header.height + nav.y)) < 1);
});

test('vertical swipes follow the finger and horizontal swipes edit only the highlighted parameter', async (t) => {
  const { page, editor, slider, image } = await openLight(
    t,
    { width: 360, height: 640 },
    { width: 450, height: 300 },
    1.25,
  );
  const photo = await image.boundingBox();
  const header = await editor.locator('header').boundingBox();
  assert.ok(photo.y - header.y - header.height >= 12 && photo.y - header.y - header.height <= 28);
  assert.equal(photo.width, 360);
  const cdp = await page.context().newCDPSession(page);
  // Start below the photo so the spare stage is exercised too.
  async function send(type, dx = 0, dy = 0) {
    await cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x: 180 + dx, y: 370 + dy }],
    });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
  }
  const up = () => send('touchEnd');
  const down = () => send('touchStart');
  const vertical = (dy) => send('touchMove', 0, dy);
  const check = async (label) => await editor.getByRole('slider', { name: label }).waitFor();
  const row = async (label) =>
    editor
      .getByText(label, { exact: true })
      .first()
      .evaluate((el) => {
        const value = el.nextElementSibling.getBoundingClientRect();
        return {
          top: el.getBoundingClientRect().y,
          x: value.x,
          width: value.width,
          list: el.parentNode.getBoundingClientRect().width,
        };
      });
  await down();
  await vertical(-44);
  await check('Contrast');
  const before = await row('Highlights');
  await vertical(-54);
  assert.equal(before.top - (await row('Highlights')).top, 10);
  await vertical(-67);
  await vertical(-65);
  await check('Contrast');
  await vertical(-280);
  await check('Brightness');
  await vertical(-302);
  await check('Brightness');
  await vertical(-258);
  await check('Blacks');
  await up();
  await down();
  await vertical(230);
  await check('Exposure');
  await up();
  for (const [label, dx, expected] of [
    ['Exposure', 135, '1.5'],
    ['Highlights', -135, '-30'],
    ['Whites', 135, '30'],
  ]) {
    if (label !== 'Exposure') {
      await down();
      await vertical(-88);
      await up();
    }
    await down();
    await send('touchMove', dx, 9);
    await up();
    await check(label);
    assert.equal(await slider.getAttribute('aria-valuenow'), expected);
  }
  await down();
  for (const [dy, label, expected] of [
    [176, 'Exposure', '1.5'],
    [88, 'Highlights', '-30'],
    [0, 'Whites', '30'],
  ]) {
    await vertical(dy);
    await check(label);
    assert.equal(await slider.getAttribute('aria-valuenow'), expected);
    const metrics = await row(label);
    assert.deepEqual(metrics, { ...before, top: metrics.top });
  }
  await up();
});
