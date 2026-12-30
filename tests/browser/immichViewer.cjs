// With Vite running and Playwright + Chromium installed, run node --test tests/browser/immichViewer.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend(offline = false) {
  window.previews = [];
  window.connects = 0;
  window.delayed = new Map();
  window.canceled = [];
  const items = ['a', 'b', 'c'].map((id) => ({
    id,
    originalFileName: id + '.jpg',
    fileCreatedAt: '2026-01-01T10:00:00Z',
    width: 100,
    height: 75,
    version: '1',
    thumbhash: id === 'c' ? 'G502RycI9wiIh4hwj3CI+AiIgIAICIgA' : null,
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
        case 'mobile_immich_cancel':
          window.canceled.push(window.delayed.get(args.requestId)?.id);
          return;
        case 'mobile_immich_profile':
          return { serverUrl: 'https://immich.example.org', cached: null };
        case 'mobile_immich_connect':
          window.connects++;
          return {
            items,
            scope: 'photos',
            more: false,
            userName: 'test',
            version: '1',
            offline: offline && !window.reconnected,
          };
        case 'mobile_immich_stacks':
          return window.stacked ? [{ cover: items[1], members: ['x', 'b', 'y', 'z'] }] : [];
        case 'mobile_immich_stack':
          return {
            photos: ['x', 'b', 'y', 'z'].map((id) => ({ ...items[1], id, originalFileName: id + '.jpg' })),
            snapshots: [],
          };
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: 'en' };
        case 'load_metadata':
          return { adjustments: null };
        case 'load_image':
          return new Promise((resolve) => {
            window.finishLoad = () => resolve({ width: 100, height: 75, is_raw: false });
          });
        case 'calculate_auto_adjustments':
          return { exposure: 1 };
        case 'mobile_immich_save':
          return { cover: { ...items[1], id: 'out', originalFileName: 'render.jpg' }, members: ['out', 'b'] };
        case 'apply_adjustments':
        case 'mobile_immich_thumbnail': {
          if (window.corrupt && (args.preview || args.assetId === 'c')) return new ArrayBuffer(4);
          if (args.preview) {
            window.previews.push(args.assetId);
            if (window.missingPreview) throw 'offline';
            if (window.delayNeighbors && args.assetId !== 'b') {
              await new Promise((resolve) => window.delayed.set(args.requestId, { id: args.assetId, resolve }));
            }
          }
          if (args.assetId === 'out' && args.preview && window.badPreview && !args.refresh) return new ArrayBuffer(4);
          if (args.assetId === 'out' && !window.outputReady) throw 'missing';
          const canvas = document.createElement('canvas');
          canvas.width = 100;
          canvas.height = 75;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = { a: 'red', b: 'green', c: 'blue', out: 'blue' }[
            args.assetId ?? (args.jsAdjustments.exposure ? 'a' : 'b')
          ];
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
        }
        case 'mobile_immich_pin_status':
          return new Promise((resolve, reject) => window.pending.push({ id: args.photo.id, resolve, reject }));
        case 'mobile_immich_open':
          window.actions.push([command, args.photo?.id]);
          return new Promise((resolve) => {
            window.finishDownload = () => resolve({ path: '/photos/a.jpg', assetId: 'a', offline: false });
          });
        case 'mobile_immich_unpin':
        case 'mobile_immich_prepare_pin':
          window.actions.push([command, args.assetId]);
          throw 'offline';
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

async function checkPhotoPosition(t, viewport, insets, expected) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets });
  page.setDefaultTimeout(10000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('a.jpg').tap();
  const preview = page.getByAltText('a.jpg');
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  const image = editor.locator('img').first();
  async function bounds(photo) {
    await photo.evaluate((img) => img.decode());
    return photo.boundingBox();
  }
  const opened = await bounds(preview);
  await button('Zoom In').tap();
  const zoomed = await bounds(preview);
  assert.equal(zoomed.y + zoomed.height / 2, opened.y + opened.height / 2);
  assert.equal(zoomed.width, opened.width * 2);
  await button('Reset Zoom').tap();
  assert.deepEqual(await bounds(preview), opened);
  await button('Edit Image').tap();
  await button('Cancel Download').waitFor();
  const downloading = await bounds(preview);
  await page.evaluate(() => window.finishDownload());
  await page.waitForFunction(() => !!window.finishLoad);
  const loading = await bounds(image);
  await editor.evaluate((dialog) => {
    window.startupFrames = [];
    function sample() {
      const { x, y, width, height } = dialog.querySelector('img').getBoundingClientRect();
      window.startupFrames.push({ x, y, width, height });
      if (!dialog.querySelector('nav button:enabled')) requestAnimationFrame(sample);
    }
    sample();
    window.finishLoad();
  });
  await editor.locator('nav button:enabled').first().waitFor();
  const ready = await bounds(image);
  await button('Tools').tap();
  await button('Auto Adjust').tap();
  await editor.getByRole('button', { name: 'Confirm', disabled: false }).waitFor();
  const editing = await bounds(image);
  await button('Confirm').tap();
  await button('Tools').waitFor();
  const confirmed = await bounds(image);
  const startup = await page.evaluate(() => window.startupFrames);
  for (const [phase, rect] of Object.entries({ opened, downloading, loading, ...startup, ready, editing, confirmed })) {
    assert.ok(Math.abs(rect.x + rect.width / 2 - (expected.centerX ?? viewport.width / 2)) < 0.5, phase);
    assert.ok(Math.abs(rect.y - expected.y) < 0.5, phase + ' top ' + rect.y);
    assert.ok(Math.abs(rect.height - expected.height) < 0.5, phase);
    assert.ok(Math.abs(rect.width - expected.height * 4 / 3) < 0.5, phase);
  }
}

test('a photo stays at the tool position during download, editor startup and editing', async (t) => {
  await checkPhotoPosition(t, { width: 360, height: 810 }, { top: 34, bottom: 14 }, { y: 190.9, height: 270 });
});

test('a height-limited photo keeps its size when opening Auto Adjust and confirming', async (t) => {
  await checkPhotoPosition(t, { width: 720, height: 360 }, {}, { y: 72, height: 160 });
});

test('a wide photo keeps clear of the landscape panel before and after the editor opens', async (t) => {
  await checkPhotoPosition(t, { width: 700, height: 500 }, {}, { y: 72, height: 300, centerX: 269 });
});

test('the viewer and editor reduce the top inset equally on a short screen', async (t) => {
  await checkPhotoPosition(t, { width: 640, height: 280 }, {}, { y: 70, height: 84 });
});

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

test('offline viewer warms both adjacent previews after the current photo and reuses them in both directions', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend, true);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.getByRole('button', { name: 'b.jpg' }).click();
  await page.getByAltText('b.jpg').evaluate((img) => img.decode());
  assert.deepEqual(await page.evaluate(() => window.previews), ['b', 'a', 'c']);
  for (const [step, id] of [
    [1, 'c'],
    [-1, 'b'],
    [-1, 'a'],
  ]) {
    await page.mouse.move(180, 300);
    await page.mouse.down();
    await page.mouse.move(180 - step * 100, 300);
    await page.mouse.up();
    await page.getByAltText(id + '.jpg').evaluate((img) => img.decode());
  }
  assert.deepEqual(await page.evaluate(() => window.previews), ['b', 'a', 'c']);
  assert.deepEqual(await page.evaluate(() => window.actions), []);
  const status = page.getByRole('dialog').getByRole('status').filter({ hasText: 'Offline' });
  await status.waitFor();
  await page.evaluate(() => {
    window.reconnected = true;
    window.dispatchEvent(new Event('online'));
  });
  await status.waitFor({ state: 'detached' });
  await page.getByAltText('a.jpg').evaluate((img) => img.decode());
});

test('swiping promotes an in-flight neighbor and close releases it, ignoring late responses', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.evaluate(() => {
    window.delayNeighbors = true;
  });
  const middle = page.getByRole('button', { name: 'b.jpg' });
  await middle.click();
  await page.waitForFunction(() => window.delayed.size === 2);
  await page.mouse.move(180, 300);
  await page.mouse.down();
  await page.mouse.move(80, 300);
  await page.mouse.up();
  await page.getByRole('dialog', { name: 'c.jpg' }).waitFor();
  await page.waitForFunction(() => window.canceled.length);
  assert.deepEqual(await page.evaluate(() => window.canceled), ['a']);
  await page.keyboard.press('Escape');
  await middle.waitFor();
  await page.waitForFunction(() => window.canceled.length === 2);
  assert.deepEqual(await page.evaluate(() => window.canceled), ['a', 'c']);
  await page.evaluate(() => {
    window.delayNeighbors = false;
    for (const request of window.delayed.values()) request.resolve();
  });
  await middle.click();
  await page.getByAltText('b.jpg').evaluate((img) => img.decode());
  assert.deepEqual(await page.evaluate(() => window.previews), ['b', 'a', 'c', 'a', 'c']);
});

test('opening a stack warms only the immediate neighbors in stack order', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.addInitScript(() => {
    window.stacked = true;
  });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.locator('[data-remote="b"] button').nth(1).click();
  await page.getByRole('dialog').getByRole('button', { name: 'y.jpg' }).waitFor();
  await page.waitForFunction(() => window.previews.includes('y'));
  assert.deepEqual(await page.evaluate(() => window.previews), ['b', 'x', 'y']);
});

async function openNarrowViewer(t, offline, setup) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend, offline);
  if (setup) await page.addInitScript(setup);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.getByRole('button', { name: 'b.jpg', exact: true }).click();
  return { page, dialog: page.getByRole('dialog') };
}

test('offline thumbnail keeps a readable status above the image on a narrow stacked photo', async (t) => {
  const { dialog } = await openNarrowViewer(t, true, () => {
    window.stacked = true;
    window.missingPreview = true;
  });
  const photo = dialog.locator('img');
  await photo.evaluate((img) => img.decode());
  assert.equal(await dialog.getByRole('alert').count(), 0);
  const status = dialog.getByRole('status').filter({ hasText: 'Offline' });
  const label = await status.boundingBox();
  assert(label.y + label.height <= (await photo.boundingBox()).y);
  assert(await status.evaluate((node) => node.scrollWidth <= node.clientWidth));
  await dialog.getByRole('button', { name: 'Zoom In' }).click();
  await dialog.getByRole('button', { name: 'Reset Zoom' }).click();
  await dialog.getByRole('button', { name: /stack/i }).click();
  await dialog.getByRole('button', { name: 'y.jpg' }).waitFor();
});

test('corrupt preview falls back to a named thumbnail, but a ThumbHash alone leaves a visible error', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.corrupt = true;
  });
  await dialog.getByRole('status').waitFor();
  await dialog.getByAltText('b.jpg').evaluate((img) => img.decode());
  assert.equal(await dialog.getByRole('alert').count(), 0);
  await page.mouse.move(180, 300);
  await page.mouse.down();
  await page.mouse.move(80, 300);
  await page.mouse.up();
  const error = dialog.getByRole('alert').filter({ hasText: 'Photo unavailable' });
  await error.waitFor();
  assert(
    await error.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }),
  );
  assert.equal(await dialog.getByRole('status').count(), 0);
});

test('open preview tracks network changes and reports a failed explicit pin', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false);
  await dialog.getByAltText('b.jpg').evaluate((img) => img.decode());
  const status = dialog.getByRole('status').filter({ hasText: 'Offline' });
  assert.equal(await status.count(), 0);
  await page.context().setOffline(true);
  await status.waitFor();
  await page.evaluate(() => window.pending.forEach((request) => request.resolve(null)));
  await dialog.getByRole('button', { name: 'Make available offline' }).click();
  await dialog.getByRole('alert').filter({ hasText: 'No connection to Immich' }).waitFor();
  await page.context().setOffline(false);
  await status.waitFor({ state: 'detached' });
});

async function openMissingPreview(t, offline) {
  const { page, dialog } = await openNarrowViewer(t, offline, () => {
    window.missingPreview = true;
  });
  const status = dialog.getByRole('status').filter({ hasText: 'Offline' });
  await status.waitFor();
  return { page, dialog, status };
}

for (const [scenario, offline] of [
  ['offline startup', true],
  ['a preview failure while the browser stays online', false],
]) {
  test('the open photo recovers without a network event after ' + scenario, async (t) => {
    const { page, dialog, status } = await openMissingPreview(t, offline);
    await page.evaluate(() => {
      window.missingPreview = false;
      window.reconnected = true;
    });
    await dialog.locator('img[alt="b.jpg"][data-ready="true"]').waitFor();
    await status.waitFor({ state: 'detached' });
  });
}

test('persistent preview failures back off even while login succeeds', async (t) => {
  const { page } = await openMissingPreview(t, false);
  await page.waitForFunction(() => window.previews.filter((id) => id === 'b').length >= 2);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.previews.filter((id) => id === 'b').length), 2);
  assert.equal(await page.evaluate(() => window.connects), 2);
});

async function saveEdit(t, setup) {
  const { page } = await openNarrowViewer(t, false, setup);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Edit Image').click();
  await page.waitForFunction(() => !!window.finishDownload);
  await page.evaluate(() => window.finishDownload());
  await page.waitForFunction(() => !!window.finishLoad);
  await page.evaluate(() => window.finishLoad());
  for (const name of ['Tools', 'Auto Adjust', 'Confirm', 'Export', 'Save']) await button(name).click();
  const dialog = page.getByRole('dialog', { name: 'render.jpg' });
  await dialog.waitFor();
  return { page, dialog };
}

function visiblePixel(dialog) {
  const image = [...dialog.querySelectorAll('img')].find(
    (img) => img.naturalWidth && Number(getComputedStyle(img).opacity) > 0.9,
  );
  if (!image) return null;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.drawImage(image, 0, 0);
  return [...ctx.getImageData(1, 1, 1, 1).data].slice(0, 3);
}

test('saving keeps the edit visible until Immich provides the new preview', async (t) => {
  const { page, dialog } = await saveEdit(t);
  await page.waitForFunction(() => window.previews.includes('out'));
  await page.waitForTimeout(100);
  assert.deepEqual(await dialog.evaluate(visiblePixel), [255, 0, 0]);
  assert.equal(await dialog.getByRole('alert').count(), 0);
  await page.evaluate(() => {
    window.outputReady = true;
  });
  await dialog.getByAltText('render.jpg').and(dialog.locator('[data-ready="true"]')).waitFor();
  assert.deepEqual(await dialog.evaluate(visiblePixel), [0, 0, 255]);
  assert.equal(await dialog.getByRole('alert').count(), 0);
});

test('a permanently missing Immich preview reports the failure and keeps the edit visible', async (t) => {
  const { page, dialog } = await saveEdit(t);
  await dialog.getByRole('alert').filter({ hasText: 'Edit saved' }).waitFor({ timeout: 8000 });
  assert.deepEqual(await dialog.evaluate(visiblePixel), [255, 0, 0]);
  const attempts = await page.evaluate(() => window.previews.filter((id) => id === 'out').length);
  assert.ok(attempts > 1 && attempts <= 5);
});

test('a corrupt saved preview is fetched again without reusing the corrupt cache entry', async (t) => {
  const { dialog } = await saveEdit(t, () => {
    window.badPreview = true;
    window.outputReady = true;
  });
  await dialog.getByAltText('render.jpg').and(dialog.locator('[data-ready="true"]')).waitFor();
  assert.deepEqual(await dialog.evaluate(visiblePixel), [0, 0, 255]);
  assert.equal(await dialog.getByRole('alert').count(), 0);
});
