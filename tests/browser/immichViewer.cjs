// With Vite running and Playwright + Chromium installed, run node --test tests/browser/immichViewer.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { longPress } = require('./selectionGesture.cjs');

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
  window.ratings ??= JSON.parse(localStorage.getItem('ratings') ?? '{}');
  window.ratingWrites = [];
  window.favorites = new Set();
  window.favoriteCalls = [];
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
            items: items
              .filter((photo) => photo.id !== window.removedId)
              .map((photo) => ({
                ...photo,
                ...(window.metered && { width: 4000, height: 3000 }),
                checksum: window.checksums?.[photo.id],
                favorite: window.cachedFavorite,
                rating: window.cachedRating,
              })),
            scope: window.testScope ?? 'photos',
            more: false,
            userName: 'test',
            version: '1',
            offline: !!window.unreachable || (offline && !window.reconnected),
            connectionError: window.connectionError,
          };
        case 'mobile_immich_albums':
          if (window.delayAlbum && args.assetId === 'c') await new Promise((resolve) => setTimeout(resolve, 40));
          return [{ id: 'travel', albumName: 'Travel', assetCount: 1 }];
        case 'mobile_immich_page':
          return { items: args.albumId === 'travel' || args.search?.value === 'lake' ? [items[1]] : [], more: false };
        case 'mobile_immich_rating': {
          const { scope, assetId, rating } = args;
          if (window.holdDetails === assetId && rating === undefined) {
            await new Promise((resolve) => (window.finishRatingRead = resolve));
          }
          if (window.removedId === assetId) {
            window.deletedChecks ??= [];
            window.deletedChecks.push([scope, assetId, args.checksum, rating ?? null]);
            throw 'changed';
          }
          if (window.ratingReadError) throw window.ratingReadError;
          if (rating !== undefined) {
            window.ratingWrites.push([scope, assetId, rating]);
            if (window.ratingError) throw window.ratingError;
            if (window.delayRating)
              await new Promise((resolve) => {
                window.finishRating = resolve;
              });
            window.ratings[assetId] = rating;
            localStorage.setItem('ratings', JSON.stringify(window.ratings));
          }
          return window.ratings[assetId] ?? 0;
        }
        case 'mobile_immich_favorite': {
          const { scope, assetId, favorite } = args;
          window.favoriteCalls.push([scope, assetId, favorite ?? null]);
          if (window.holdDetails === assetId && favorite === undefined) {
            await new Promise((resolve) => (window.finishFavoriteRead = resolve));
          }
          if (favorite === undefined && window.readError) throw window.readError;
          if (favorite !== undefined) {
            if (window.writeError) throw window.writeError;
            if (window.failures?.[assetId]) throw window.failures[assetId];
            if (window.delayWrite)
              await new Promise((resolve) => {
                window.finishFavorite = resolve;
              });
            if (favorite) window.favorites.add(assetId);
            else window.favorites.delete(assetId);
            if (window.loseResponse) throw 'offline';
          }
          return window.favorites.has(assetId);
        }
        case 'mobile_immich_stacks':
          window.stackSummary = args;
          return window.stacked ? [{ cover: items[1], members: ['x', 'b', 'y', 'z'] }] : [];
        case 'mobile_immich_stack':
          window.stackQuery = args;
          return {
            photos: ['x', 'b', 'y', 'z'].map((id) => ({ ...items[1], id, originalFileName: id + '.jpg' })),
            snapshots: [],
          };
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: window.language ?? 'en' };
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
          if (window.delayRender) await new Promise((resolve) => (window.finishRender = resolve));
          if (window.corruptFrame) return new ArrayBuffer(4);
        // Fall through and generate a valid preview.
        case 'mobile_immich_thumbnail': {
          if (window.corrupt && (args.preview || args.assetId === 'c')) return new ArrayBuffer(4);
          if (args.preview) {
            window.previews.push(args.assetId);
            if (window.missingPreview) throw 'offline';
          }
          const delayedNeighbor = args.preview && window.delayNeighbors && args.assetId !== 'b';
          if (delayedNeighbor || (window.holdPhoto && window.holdPhoto === args.assetId)) {
            await new Promise((resolve) => window.delayed.set(args.requestId, { id: args.assetId, resolve }));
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
          if (window.metered && !args.selection.allowMetered) throw 'metered';
          const assetId = args.selection.sourceId ?? args.selection.assetId;
          window.actions.push([command, assetId]);
          if (window.cachedOriginal) return { path: '/photos/b.jpg', assetId: 'b', offline: true };
          window.progress = args.progress;
          window.delayed.set(args.requestId, { id: args.selection.assetId });
          return new Promise((resolve, reject) => {
            window.failDownload = reject;
            window.askForOriginal = () => resolve({ choices: items.slice(0, 2) });
            window.finishDownload = () => resolve({ path: '/photos/' + assetId + '.jpg', assetId, offline: false });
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
  const controls = await page.locator('.photo-screen .viewer-actions').boundingBox();
  assert.ok(controls.height >= 48 + 56);
  assert.equal(controls.y + controls.height, viewport.height - (insets.bottom ?? 0));
  await button('Zoom In').tap();
  const zoomed = await bounds(preview);
  assert.equal(zoomed.y + zoomed.height / 2, opened.y + opened.height / 2);
  assert.equal(zoomed.width, opened.width * 2);
  await button('Reset Zoom').tap();
  assert.deepEqual(await bounds(preview), opened);
  await button('Edit Image').tap();
  await editor.getByRole('status').waitFor();
  const downloading = await bounds(image);
  await page.evaluate(() => window.finishDownload());
  await page.waitForFunction(() => !!window.finishLoad);
  const loading = await bounds(image);
  await editor.evaluate((dialog) => {
    window.startupFrames = [];
    function sample() {
      const { x, y, width, height } = dialog.querySelector('img').getBoundingClientRect();
      window.startupFrames.push({ x, y, width, height });
      if (!dialog.querySelector('nav button:last-child:enabled')) requestAnimationFrame(sample);
    }
    sample();
    window.finishLoad();
  });
  await editor.getByRole('button', { name: 'Export', disabled: false }).waitFor();
  const ready = await bounds(image);
  await button('Tools').tap();
  await button('Auto Adjust').tap();
  await editor.getByRole('button', { name: 'Confirm', disabled: false }).waitFor();
  const editing = await bounds(image);
  await button('Confirm').tap();
  await button('Tools').waitFor();
  const confirmed = await bounds(image);
  const startup = await page.evaluate(() => window.startupFrames);
  // The viewer uses all space between its bars. Only editing reserves a tool dock.
  const top = (insets.top ?? 0) + 56;
  const bottom = controls.y;
  const height = Math.min(viewport.width * 0.75, bottom - top - Math.min(32, (bottom - top) / 4));
  assert.ok(Math.abs(opened.y + opened.height / 2 - (top + bottom) / 2) < 0.5);
  assert.ok(Math.abs(opened.x + opened.width / 2 - viewport.width / 2) < 0.5);
  assert.ok(Math.abs(opened.height - height) < 0.5);
  for (const [phase, rect] of Object.entries({ downloading, loading, ...startup, ready, editing, confirmed })) {
    assert.ok(Math.abs(rect.x + rect.width / 2 - (expected.centerX ?? viewport.width / 2)) < 0.5, phase);
    assert.ok(Math.abs(rect.y - expected.y) < 0.5, phase + ' top ' + rect.y);
    assert.ok(Math.abs(rect.height - expected.height) < 0.5, phase);
    assert.ok(Math.abs(rect.width - (expected.height * 4) / 3) < 0.5, phase);
  }
}

test('download and preparation already use the final editor frame', async (t) => {
  await checkPhotoPosition(t, { width: 360, height: 810 }, { top: 34, bottom: 14 }, { y: 190.9, height: 270 });
});

test('a height-limited photo keeps its size when opening Auto Adjust and confirming', async (t) => {
  await checkPhotoPosition(t, { width: 720, height: 360 }, {}, { y: 72, height: 160 });
});

test('a wide photo uses the full viewer and leaves room for the landscape panel when editing', async (t) => {
  await checkPhotoPosition(t, { width: 700, height: 500 }, {}, { y: 72, height: 300, centerX: 269 });
});

test('the viewer and editor centre in their own free space on a short screen', async (t) => {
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
  const dialog = page.locator('dialog.photo-screen');
  const more = dialog.getByRole('button', { name: 'More', exact: true });
  const menu = page.getByRole('dialog', { name: 'More actions' });
  const hide = () => menu.getByRole('button', { name: 'Close' }).click();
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
  await more.click();
  await cloud.waitFor();
  await hide();
  const rect = await edit.boundingBox();
  await page.evaluate(() => {
    window.framesSeen = [];
    function sample() {
      const dialog = document.querySelector('dialog[open]');
      const buttons = [...dialog.querySelectorAll('button')];
      const edit = buttons.find((b) => b.getAttribute('aria-label') === 'Edit Image');
      const more = edit?.nextElementSibling;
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
        more: !!more && more.offsetWidth >= 48 && more.offsetHeight >= 48 && !!more.querySelector('svg'),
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
  await more.click();
  assert(await menu.locator('button[aria-busy=true]').isDisabled());
  await hide();
  await swipe(1, 'c');
  await swipe(-1, 'b');
  await resolve('b', []);
  await more.click();
  await menu.getByRole('button', { pressed: true }).waitFor();
  await resolve('c', null);
  await page.waitForFunction(() => document.querySelector('dialog[open] img[alt="b.jpg"]')?.naturalWidth === 100);
  const pixel = await dialog.locator('img[alt="b.jpg"]').evaluate((image) => {
    const context = document.createElement('canvas').getContext('2d');
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  });
  assert.deepEqual(pixel, [0, 128, 0, 255]);
  assert(await menu.getByRole('button', { pressed: true }).isEnabled());
  await hide();
  await swipe(1, 'c');
  await resolve('c', 'failure');
  await dialog.getByRole('alert').waitFor();
  await more.click();
  assert(await menu.locator('button[aria-busy=false]').isDisabled());
  await hide();
  await swipe(-1, 'b');
  await resolve('b', []);
  await more.click();
  await menu.getByRole('button', { pressed: true }).waitFor();
  const frames = await page.evaluate(() => window.framesSeen);
  assert(frames.length > 5);
  for (const frame of frames) assert.deepEqual(frame, { ...rect, more: true });
  await menu.getByRole('button', { pressed: true }).click();
  assert.deepEqual(await page.evaluate(() => window.actions), [['mobile_immich_unpin', 'b']]);
});

test('the viewer centres the photo in the free space and accepts swipes next to either toolbar', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom: 48 } });
  page.setDefaultTimeout(4000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.getByRole('button', { name: 'b.jpg' }).tap();
  const viewer = page.getByRole('dialog');
  const photo = viewer.getByAltText('b.jpg');
  await photo.evaluate((img) => img.decode());
  const header = await viewer.locator('.viewer-header').boundingBox();
  const bar = await viewer.locator('.viewer-actions').boundingBox();
  const bounds = await photo.boundingBox();
  assert.ok(Math.abs(bounds.y * 2 + bounds.height - (header.y + header.height + bar.y)) < 1);
  async function swipe(x, y, dx, next) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await viewer.getByAltText(next).evaluate((img) => img.decode());
  }
  await swipe(250, bar.y - 8, -110, 'c.jpg');
  await swipe(110, header.y + header.height + 8, 110, 'b.jpg');
  await swipe(178, header.y + 24, -98, 'c.jpg');
  await page.setViewportSize({ width: 800, height: 360 });
  await swipe(640, 150, 100, 'b.jpg');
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
  await page.evaluate(releasePhoto);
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
  await page.getByRole('dialog').getByRole('button', { name: 'b.jpg', pressed:true }).click();
  const bar = page.getByRole('dialog').locator('.bottom-bar');
  assert.equal(await bar.locator('button').count(), 4);
  const album = await bar.getByRole('button', { name: 'Album', exact: true }).boundingBox();
  assert.ok(album.x > 180, 'Album retains slot 4 if editing a version is unavailable');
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

async function swipePhoto(page, dx) {
  await page.mouse.move(160, 250);
  await page.mouse.down();
  await page.mouse.move(160 + dx, 250);
  await page.mouse.up();
}

function releasePhoto() {
  window.holdPhoto = undefined;
  window.delayNeighbors = false;
  for (const request of window.delayed.values()) request.resolve();
}

test('the header only shows a spinner when the photo takes a while to open', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.holdPhoto = 'b';
  });
  const spinner = dialog.locator('.viewer-header .animate-spin');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await dialog.waitFor();
  assert.equal(await spinner.count(), 0);
  await spinner.waitFor();
  assert.equal(await spinner.evaluate((icon) => getComputedStyle(icon).animationName), 'none');
  await page.evaluate(releasePhoto);
  await dialog.getByAltText('b.jpg').waitFor();
  assert.equal(await spinner.count(), 0);
});

test('swiping keeps the photo and its controls together until the next image loads', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.holdPhoto = 'c';
    window.ratings = { b: 4, c: 2 };
  });
  const favorite = dialog.getByRole('button', { name: 'Favorite' });
  await favorite.click();
  await dialog.getByRole('button', { name: 'Favorite', pressed: true }).waitFor();
  await dialog.getByRole('img', { name: '4 Stars' }).waitFor();
  await dialog.getByAltText('b.jpg').waitFor();
  await swipePhoto(page, -100);
  await page.waitForFunction(() => window.favoriteCalls.some(([, id]) => id === 'c'));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await favorite.getAttribute('aria-pressed'), 'true');
  assert.ok(await dialog.getByRole('img', { name: '4 Stars' }).isVisible());
  assert.ok(await dialog.getByText('Travel', { exact: true }).isVisible());
  assert.deepEqual(await dialog.evaluate(visiblePixel), [0, 128, 0]);
  assert.equal(await dialog.locator('.animate-spin').count(), 0);
  await page.evaluate(releasePhoto);
  await dialog.getByAltText('c.jpg').waitFor();
  await dialog.getByRole('img', { name: '2 Stars' }).waitFor();
  await dialog.getByRole('button', { name: 'Favorite', pressed: false }).click();
  await dialog.getByRole('button', { name: 'Favorite', pressed: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), ['b', 'c']);
});

test('swipes keep an opaque image, five shortcuts and the rating visible in every frame', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.delayNeighbors = true;
    window.delayAlbum = true;
  });
  await dialog.getByAltText('b.jpg').waitFor();
  await dialog.getByRole('img', { name: 'No Rating' }).waitFor();
  await page.evaluate(() => {
    window.badFrames = [];
    function sample() {
      const viewer = document.querySelector('dialog.photo-screen[open]');
      const image =
        viewer &&
        [...viewer.querySelectorAll('.viewer-area img')].some(
          (img) => img.naturalWidth && getComputedStyle(img).opacity === '1',
        );
      const icons = viewer?.querySelectorAll('.immich-shortcuts button svg').length;
      const star = !!viewer?.querySelector('.review-context > span svg, .review-context > svg');
      const album = viewer?.querySelector('.review-context')?.textContent.includes('Travel');
      const spinner = !!viewer?.querySelector('.animate-spin');
      if (!image || icons !== 5 || !star || !album || spinner)
        window.badFrames.push({ image, icons, star, album, spinner });
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await swipePhoto(page, -100);
  await page.getByRole('dialog', { name: 'c.jpg' }).waitFor();
  await page.evaluate(releasePhoto);
  await dialog.getByAltText('c.jpg').waitFor();
  for (const name of ['b.jpg', 'a.jpg']) {
    await swipePhoto(page, 100);
    await dialog.getByAltText(name).waitFor();
  }
  assert.deepEqual(await page.evaluate(() => window.badFrames), []);
});

test('slow metadata keeps the heart and stars visible without authorizing a write', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.holdDetails = 'c';
    window.cachedFavorite = true;
    window.cachedRating = 3;
  });
  const favorite = dialog.getByRole('button', { name: 'Favorite' });
  const rate = dialog.getByRole('button', { name: 'Rate', exact: true });
  await dialog.getByRole('img', { name: 'No Rating' }).waitFor();
  await dialog.getByAltText('b.jpg').waitFor();
  await swipePhoto(page, -100);
  await dialog.getByAltText('c.jpg').waitFor();
  await page.waitForFunction(() => window.finishFavoriteRead && window.finishRatingRead);
  assert.equal(await dialog.locator('.animate-spin').count(), 0);
  assert.ok(await favorite.isDisabled());
  assert.ok(await rate.isDisabled());
  assert.equal(await favorite.getAttribute('aria-pressed'), 'true');
  assert.ok(await dialog.getByRole('img', { name: '3 Stars' }).isVisible());
  await page.evaluate(() => {
    window.finishFavoriteRead();
    window.finishRatingRead();
  });
  await dialog.getByRole('img', { name: 'No Rating' }).waitFor();
  await dialog.getByRole('button', { name: 'Favorite', pressed: false, disabled: false }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), []);
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), []);
});

test('choosing a stack original preserves the open search and the fitted preview', async (t) => {
  const { page } = await openNarrowViewer(t, false);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Edit Image').click();
  const preview = page.getByRole('dialog', { name: 'Edit Image' }).locator('img').first();
  const bounds = await preview.boundingBox();
  await button('Tools').click();
  const search = page.getByRole('searchbox');
  await search.fill('expos');
  await page.evaluate(() => window.askForOriginal());
  await page.getByRole('dialog', { name: 'b.jpg' }).getByRole('button', { name: 'a.jpg' }).click();
  assert.equal(await search.inputValue(), 'expos');
  assert.deepEqual(await preview.boundingBox(), bounds);
  assert.deepEqual(await page.evaluate(() => window.actions), [
    ['mobile_immich_open', 'b'],
    ['mobile_immich_open', 'a'],
  ]);
  await button('Exposure').click();
  await page.evaluate(() => window.finishDownload());
  await page.waitForFunction(() => !!window.finishLoad);
  await page.evaluate(() => window.finishLoad());
  await page.getByRole('slider', { name: 'Exposure', disabled: false }).waitFor();
});

test('preparation starts before metadata reconciliation for both cached and unsized originals', async (t) => {
  const { page } = await openNarrowViewer(t, false);
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  for (const cached of [true, false]) {
    await page.getByRole('button', { name: 'Edit Image' }).click();
    if (!cached) await page.evaluate(() => window.progress.onmessage({ phase: 'download', percent: null }));
    await page.evaluate(() => window.progress.onmessage({ phase: 'preparing' }));
    await editor.getByRole('status').filter({ hasText: 'Preparing image…' }).waitFor();
    assert.ok(await editor.getByRole('button', { name: 'Export' }).isDisabled());
    await editor.getByRole('button', { name: 'Cancel' }).click();
  }
});

test('all loading modes keep transfer progress above portrait tools with reduced motion', async (t) => {
  const { page } = await openNarrowViewer(t, false);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom: 16 } });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  const picker = page.getByRole('dialog', { name: 'Tools' });
  for (const mode of ['progress', 'focus', 'islands']) {
    await page.evaluate((mode) => localStorage.setItem('irris.loadingAnimation', mode), mode);
    await button('Edit Image').click();
    await page.evaluate(() => window.progress.onmessage({ phase: 'download', percent: 46 }));
    const status = editor.getByRole('status', { includeHidden: true }).filter({ hasText: '46 %' });
    await status.waitFor();
    await button('Tools').click();
    assert.equal(await picker.evaluate((node) => node.getAnimations().length), 0);
    const sheet = await picker.boundingBox();
    assert.equal(sheet.y, 264);
    assert.equal(sheet.height, 360);
    const badge = await status.boundingBox();
    assert.ok(badge.y >= 80 && badge.y + badge.height <= sheet.y, mode);
    await page.setViewportSize({ width: 320, height: 520 });
    await page.evaluate(() => document.documentElement.style.setProperty('--ime-bottom', '256px'));
    const compact = await status.boundingBox();
    const percent = await status.locator('strong').boundingBox();
    const top = (await picker.boundingBox()).y;
    assert.ok(compact.y >= 80 && compact.y + compact.height <= top, mode);
    assert.ok(percent.y >= 80 && percent.y + percent.height <= top, mode);
    await page.evaluate(() => document.documentElement.style.removeProperty('--ime-bottom'));
    await page.setViewportSize({ width: 320, height: 640 });
    await picker.getByRole('button', { name: 'Close', exact: true }).click();
    await button('Cancel').click();
  }
});

test('the editor reports transfer progress and waits for the first rendered frame', async (t) => {
  const { page } = await openNarrowViewer(t, false, () => {
    window.delayRender = true;
  });
  await page.getByRole('button', { name: 'Edit Image' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  const status = editor.getByRole('status');
  const output = editor.getByRole('button', { name: 'Export' });
  await editor.getByText('b.jpg', { exact: true }).waitFor();
  await editor.getByRole('button', { name: 'Tools' }).waitFor();
  await page.evaluate(() => window.progress.onmessage({ phase: 'download', percent: null }));
  assert.equal(await status.textContent(), 'Loading original');
  await page.evaluate(() => window.progress.onmessage({ phase: 'download', percent: 46 }));
  await status.filter({ hasText: '46 %' }).waitFor();
  assert.ok(await output.isDisabled());
  await page.evaluate(() => window.progress.onmessage({ phase: 'download', percent: 100 }));
  await status.filter({ hasText: 'Preparing image…' }).waitFor();
  await page.evaluate(() => window.finishDownload());
  await page.waitForFunction(() => !!window.finishLoad);
  assert.ok(await output.isDisabled());
  await page.evaluate(() => window.finishLoad());
  await page.waitForFunction(() => !!window.finishRender);
  assert.equal(await status.textContent(), 'Preparing image…');
  assert.ok(await output.isDisabled());
  await page.evaluate(() => window.finishRender());
  await status.waitFor({ state: 'hidden' });
  assert.ok(await output.isEnabled());
});

test('cancel and Android back keep the same photo and discard stale transfer and preparation results', async (t) => {
  const { page } = await openNarrowViewer(t, false);
  const edit = page.getByRole('button', { name: 'Edit Image' });
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  await edit.click();
  await editor.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(await page.evaluate(() => window.canceled), ['b']);
  await page.evaluate(() => {
    window.progress.onmessage({ phase: 'download', percent: 99 });
    window.finishDownload();
  });
  await edit.click();
  assert.equal(await editor.getByRole('status').textContent(), 'Loading original');
  await page.evaluate(() => window.finishDownload());
  await page.waitForFunction(() => !!window.finishLoad);
  await page.evaluate(() => window.dispatchEvent(new Event('mobile-back', { cancelable: true })));
  await edit.waitFor();
  await page.evaluate(() => window.finishLoad());
  await page.getByRole('button', { name: 'Zoom In' }).click();
  await page.getByRole('button', { name: 'Reset Zoom' }).waitFor();
  assert.ok(await page.getByRole('dialog', { name: 'b.jpg' }).isVisible());
  assert.equal(await editor.count(), 0);
});

test('retry after a download or first-frame error can open a cached original directly', async (t) => {
  const { page } = await openNarrowViewer(t, false);
  const edit = page.getByRole('button', { name: 'Edit Image' });
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  await edit.click();
  await page.evaluate(() => window.failDownload('offline'));
  await page.getByRole('alert').waitFor();
  await page.evaluate(() => {
    window.cachedOriginal = true;
    window.corruptFrame = true;
  });
  await edit.click();
  await page.waitForFunction(() => !!window.finishLoad);
  assert.equal(await editor.getByRole('status').textContent(), 'Preparing image…');
  await page.evaluate(() => {
    window.finishLoad();
    delete window.finishLoad;
  });
  await editor.getByRole('alert').waitFor();
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await page.evaluate(() => {
    window.corruptFrame = false;
  });
  await edit.click();
  await page.waitForFunction(() => !!window.finishLoad);
  await page.evaluate(() => window.finishLoad());
  await editor.getByRole('button', { name: 'Export', disabled: false }).waitFor();
});

test('offline thumbnail keeps a readable status above the image on a narrow stacked photo', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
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
  assert.deepEqual(await page.evaluate(() => window.stackSummary), { scope: 'photos', offline: true });
  assert.deepEqual(await page.evaluate(() => window.stackQuery), { scope: 'photos', assetId: 'b', offline: true });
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
  await dialog.getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: 'Make available offline' }).click();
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

for (const entry of ['gallery', 'album', 'search']) {
  test('favorite and undo use the displayed Immich photo from ' + entry, async (t) => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(5000);
    await page.addInitScript(installBackend);
    await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
    const button = (name) => page.getByRole('button', { name, exact: true });
    if (entry === 'album') {
      await button('Library').tap();
      await button('Travel').tap();
    } else if (entry === 'search') {
      await button('Search').tap();
      await page.getByRole('searchbox').fill('lake');
      await page.getByRole('searchbox').press('Enter');
    }
    const favorite = (pressed) => page.getByRole('button', { name: 'Favorite', pressed });
    await button('b.jpg').tap();
    await favorite(false).tap();
    await favorite(true).waitFor();
    await button('Close').tap();
    await button('b.jpg').tap();
    await favorite(true).tap();
    await favorite(false).waitFor();
    await button('Undo').tap();
    await favorite(true).waitFor();
    assert.deepEqual(
      await page.evaluate(() => window.favoriteCalls),
      [null, true, null, false, true].map((value) => ['photos', 'b', value]),
    );
  });
}

test('favorite writes stay on their version, including during a rapid reopen', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.stacked = true;
    window.delayWrite = true;
  });
  const button = (name) => dialog.getByRole('button', { name, exact: true });
  await button('Stack').click();
  await button('y.jpg').click();
  await button('Favorite').click();
  await page.waitForFunction(() => window.finishFavorite);
  assert(await button('Favorite').isDisabled());
  await button('Stack').click();
  await button('x.jpg').click();
  await dialog.getByRole('button', { name: 'Favorite', pressed: false }).waitFor();
  await button('Stack').click();
  await button('y.jpg').click();
  assert(await button('Favorite').isDisabled());
  await page.evaluate(() => window.finishFavorite());
  await dialog.getByRole('button', { name: 'Favorite', pressed: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), ['y']);
});

test('missing permissions never report a successful change', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.writeError = 'forbidden';
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Favorite').click();
  await dialog.getByRole('alert').filter({ hasText: 'permissions' }).waitFor();
  assert.equal(await button('Favorite').getAttribute('aria-pressed'), 'false');
  assert(await button('Favorite').isDisabled());
  await button('Close').click();
  await page.evaluate(() => {
    window.readError = 'forbidden';
  });
  await button('b.jpg').click();
  await dialog.getByRole('alert').filter({ hasText: 'permissions' }).waitFor();
  assert(await button('Favorite').isDisabled());
  assert.equal(await button('Favorite').getAttribute('aria-pressed'), null);
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), []);
  await page.evaluate(() => {
    window.readError = 'not-owned';
  });
  await button('Retry').click();
  await dialog.getByRole('alert').filter({ hasText: 'your own photos' }).waitFor();
  await page.evaluate(() => {
    window.readError = 'changed';
  });
  await button('Retry').click();
  await dialog.getByRole('alert').filter({ hasText: 'Could not sync' }).waitFor();
  await page.evaluate(() => {
    window.readError = undefined;
  });
  await button('Retry').click();
  await dialog.getByRole('button', { name: 'Favorite', pressed: false, disabled: false }).waitFor();
});

test('undo after a lost response restores the original favorite on Immich', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false);
  await page.evaluate(() => {
    window.loseResponse = true;
    window.unreachable = true;
  });
  await dialog.getByRole('button', { name: 'Favorite' }).click();
  const pending = dialog.getByRole('status').filter({ hasText: 'Pending sync' });
  await pending.waitFor();
  await dialog.getByRole('button', { name: 'Undo' }).click();
  await dialog.getByRole('button', { name: 'Favorite', pressed: false }).waitFor();
  await pending.waitFor();
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), ['b']);
  await page.evaluate(() => {
    window.loseResponse = false;
    window.unreachable = false;
    window.dispatchEvent(new Event('online'));
  });
  await dialog.getByRole('status').filter({ hasText: 'Removed from favorites' }).waitFor();
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), []);
});

test('offline favorite survives a restart and syncs when Immich reconnects', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.cachedFavorite = false;
  });
  const favorite = (pressed) => dialog.getByRole('button', { name: 'Favorite', pressed });
  const pending = dialog.getByRole('status').filter({ hasText: 'Pending sync' });
  await favorite(false).click();
  await favorite(true).waitFor();
  await pending.waitFor();
  await page.reload();
  await page.getByRole('button', { name: 'b.jpg', exact: true }).click();
  await favorite(true).waitFor();
  await pending.waitFor();
  assert.deepEqual(await page.evaluate(() => window.favoriteCalls), []);
  await page.evaluate(() => {
    window.reconnected = true;
    window.dispatchEvent(new Event('online'));
  });
  await dialog.getByRole('status').filter({ hasText: 'Added to favorites' }).waitFor();
  await pending.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), ['b']);
});

test('undo and repeated offline taps cancel an unsent change without overwriting a newer server value', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.cachedFavorite = true;
  });
  const favorite = (pressed) => dialog.getByRole('button', { name: 'Favorite', pressed });
  const pending = dialog.getByRole('status').filter({ hasText: 'Pending sync' });
  await favorite(true).click();
  await pending.waitFor();
  await dialog.getByRole('button', { name: 'Undo' }).click();
  await favorite(true).waitFor();
  await pending.waitFor({ state: 'detached' });
  await favorite(true).click();
  await favorite(false).click();
  await pending.waitFor({ state: 'detached' });
  await page.evaluate(() => {
    window.reconnected = true;
    window.dispatchEvent(new Event('online'));
  });
  await favorite(false).waitFor();
  assert.deepEqual(await page.evaluate(() => window.favoriteCalls.filter(([, , value]) => value !== null)), []);
});

test('a different account cannot see or replay pending changes for the same asset ID', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.cachedFavorite = false;
    window.testScope = sessionStorage.getItem('test-account') ?? 'photos';
    window.reconnected = !!sessionStorage.getItem('test-account');
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Favorite').click();
  await dialog.getByRole('status').filter({ hasText: 'Pending sync' }).waitFor();
  await page.evaluate(() => sessionStorage.setItem('test-account', 'other'));
  await page.reload();
  await button('b.jpg').click();
  await dialog.getByRole('button', { name: 'Favorite', pressed: false, disabled: false }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.favoriteCalls), [['other', 'b', null]]);
  await page.evaluate(() => sessionStorage.setItem('test-account', 'photos'));
  await page.reload();
  // Sync must run with the viewer closed too.
  await page.waitForFunction(() => window.favorites.has('b'));
  assert.deepEqual(await page.evaluate(() => window.favoriteCalls), [['photos', 'b', null], ['photos', 'b', true]]);
  await button('b.jpg').click();
  await dialog.getByRole('button', { name: 'Favorite', pressed: true }).waitFor();
});

test('removed photos and revoked permissions are reported once and do not block later favorites', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.cachedFavorite = false;
    window.failures = { a: 'changed', b: 'forbidden' };
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  for (const id of ['b', 'a', 'c']) {
    if (id !== 'b') await button(id + '.jpg').click();
    await button('Favorite').click();
    await dialog.getByRole('status').filter({ hasText: 'Pending sync' }).waitFor();
    await button('Close').click();
  }
  await page.evaluate(() => {
    window.reconnected = true;
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(() => window.favorites.has('c'));
  for (const [id, error] of [
    ['a', 'Could not sync'],
    ['b', 'permissions'],
  ]) {
    await button(id + '.jpg').click();
    await dialog.getByRole('alert').filter({ hasText: error }).waitFor();
    assert(await button('Favorite').isDisabled());
    await button('Close').click();
  }
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await button('c.jpg').click();
  await dialog.getByRole('button', { name: 'Favorite', pressed: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), ['c']);
  assert.deepEqual(await page.evaluate(() => window.favoriteCalls.filter(([, , value]) => value !== null)), [
    ['photos', 'a', true],
    ['photos', 'b', true],
    ['photos', 'c', true],
  ]);
});

test('a cached timeline cannot authorize a favorite after Immich denied access', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.cachedFavorite = true;
    window.connectionError = 'forbidden';
  });
  await dialog.getByRole('alert').filter({ hasText: 'permissions' }).waitFor();
  assert(await dialog.getByRole('button', { name: 'Favorite' }).isDisabled());
  assert.deepEqual(await page.evaluate(() => window.favoriteCalls), []);
});

test('offline viewer without a known favorite state neither reads nor changes favorites', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true);
  assert(await dialog.getByRole('button', { name: 'Favorite' }).isDisabled());
  assert.deepEqual(await page.evaluate(() => window.favoriteCalls), []);
});

for (const bottom of [24, 48]) {
  test('320px German viewer, 125% type and ' + bottom + 'px Android navigation inset', async (t) => {
    const { page } = await openNarrowViewer(t, false, () => {
      window.language = 'de';
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom } });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '125%';
      window.pending.forEach((request) => request.resolve(null));
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const image = page.getByAltText('b.jpg', { exact: true });
    await image.evaluate((img) => img.decode());
    const photo = await image.boundingBox();
    async function checkTarget(target) {
      const rect = await target.boundingBox();
      assert(rect.width >= 48 && rect.height >= 48);
      assert(rect.x >= 0 && rect.x + rect.width <= 320);
      assert(rect.y >= 24 && rect.y + rect.height <= 640 - bottom);
      assert(await target.evaluate((button) => button.scrollWidth <= button.clientWidth));
      return rect;
    }
    const edit = await checkTarget(button('Bild bearbeiten'));
    assert.equal(Math.round(edit.x + edit.width / 2), 160);
    await checkTarget(button('Favorit'));
    await checkTarget(button('Mehr'));
    assert.equal((await page.locator('.photo-screen .bottom-bar').boundingBox()).height, 56);
    await button('Favorit').click();
    await checkTarget(button('Rückgängig'));
    await button('Mehr').click();
    const sheet = page.getByRole('dialog', { name: 'Weitere Aktionen' });
    await checkTarget(sheet.getByRole('button', { name: 'Schließen' }));
    await checkTarget(sheet.getByRole('button', { name: 'Offline verfügbar machen' }));
    assert.deepEqual(await image.boundingBox(), photo);
    await page.evaluate(() => window.dispatchEvent(new Event('mobile-back', { cancelable: true })));
    await sheet.waitFor({ state: 'detached' });
    assert.deepEqual(await button('Bild bearbeiten').boundingBox(), edit);
    await button('Bild bearbeiten').click();
    const editor = page.getByRole('dialog', { name: 'Bild bearbeiten' });
    await editor.getByRole('status').waitFor();
    await editor.getByRole('button', { name: 'Abbrechen' }).click();
    assert.deepEqual(await image.boundingBox(), photo);
  });
}

test('stars, rejection and clearing a rating survive reopening without changing the favorite', async (t) => {
  const { page } = await openNarrowViewer(t, false);
  const button = (name, pressed) => page.getByRole('button', { name, exact: true, pressed });
  await button('Favorite', false).click();
  await button('Favorite', true).waitFor();
  for (const stars of [1, 2, 3, 4, 5]) {
    const label = stars === 1 ? '1 Star' : stars + ' Stars';
    await button('Rate').click();
    await button(label).click();
    await page.getByRole('img', { name: label }).waitFor();
  }
  await button('More').click();
  await button('Reject').click();
  await page.getByRole('img', { name: 'Rejected' }).waitFor();
  await button('Favorite', true).waitFor();
  assert.deepEqual(await page.evaluate(() => window.favoriteCalls), [
    ['photos', 'b', null],
    ['photos', 'b', true],
  ]);
  assert.deepEqual(
    await page.evaluate(() => window.ratingWrites),
    [1, 2, 3, 4, 5, -1].map((n) => ['photos', 'b', n]),
  );
  await page.reload();
  await button('b.jpg').click();
  await page.getByRole('img', { name: 'Rejected' }).waitFor();
  await button('Rate').click();
  await button('Reject', true).waitFor();
  await button('Remove rating').click();
  await page.getByRole('img', { name: 'No Rating' }).waitFor();
  await page.reload();
  await button('b.jpg').click();
  await page.getByRole('img', { name: 'No Rating' }).waitFor();
});

test('review follows the filmstrip, advances once, undoes on the rated photo and stays on the last', async (t) => {
  const { page } = await openNarrowViewer(t, false);
  const button = (name, pressed) => page.getByRole('button', { name, exact: true, pressed });
  const current = (id) => page.getByRole('dialog', { name: id + '.jpg', exact: true });
  const auto = (checked) => page.getByRole('switch', { name: 'Auto-advance', checked });
  await button('Review').click();
  await auto(true).waitFor();
  await current('b').getByRole('button', { name: 'a.jpg' }).click();
  await current('a').waitFor();
  await button('3 Stars').click();
  await current('b').waitFor();
  await page.getByRole('status').filter({ hasText: 'a.jpg' }).getByRole('button', { name: 'Undo' }).click();
  await current('b').waitFor();
  await auto(true).click();
  await button('Reject').click();
  await button('Reject', true).waitFor();
  await current('b').waitFor();
  await auto(false).click();
  await button('5 Stars').click();
  await current('c').waitFor();
  await button('Reject').click();
  await button('Reject', true).waitFor();
  await button('Done').click();
  await current('c').getByRole('img', { name: 'Rejected' }).waitFor();
  assert.equal(await button('3 Stars').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), [
    ['photos', 'a', 3],
    ['photos', 'a', 0],
    ['photos', 'b', -1],
    ['photos', 'b', 5],
    ['photos', 'c', -1],
  ]);
});

test('a reversed swipe keeps the displayed rating without bringing back expired feedback', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.holdPhoto = 'a';
    window.cachedRating = 1;
  });
  await page.clock.install();
  await dialog.getByRole('button', { name: 'Rate', exact: true }).click();
  await page.getByRole('button', { name: '4 Stars' }).click();
  const undo = dialog.getByRole('button', { name: 'Undo' });
  await undo.waitFor();
  await page.clock.fastForward(5500);
  await undo.waitFor({ state: 'detached' });
  await page.evaluate(() => (window.holdDetails = 'b'));
  await swipePhoto(page, 100);
  await page.waitForFunction(() => window.favoriteCalls.some(([, id]) => id === 'a'));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await undo.count(), 0);
  await swipePhoto(page, -100);
  await page.waitForFunction(() => window.finishRatingRead);
  assert.ok(await dialog.getByRole('img', { name: '4 Stars' }).isVisible());
  assert.equal(await undo.count(), 0);
});

test('reversing a swipe cancels auto-advance even if the same photo stays visible', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.holdPhoto = 'a';
    window.delayRating = true;
  });
  await dialog.getByRole('button', { name: 'Review' }).click();
  await dialog.getByRole('button', { name: '4 Stars' }).click();
  await page.waitForFunction(() => window.finishRating);
  await swipePhoto(page, 100);
  await page.waitForFunction(() => window.pending.some(({ id }) => id === 'a'));
  await swipePhoto(page, -100);
  await page.evaluate(() => window.finishRating());
  await dialog.getByRole('status').filter({ hasText: 'b.jpg' }).waitFor();
  await dialog.getByRole('button', { name: '4 Stars', pressed: true }).waitFor();
  assert.equal(await dialog.getAttribute('aria-label'), 'b.jpg');
});

test('a late rating cannot advance while a manually selected photo is still loading', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.holdPhoto = 'a';
    window.holdDetails = 'a';
    window.delayRating = true;
  });
  await dialog.getByRole('button', { name: 'Review' }).click();
  await dialog.getByRole('button', { name: '4 Stars' }).click();
  await page.waitForFunction(() => window.finishRating);
  await swipePhoto(page, 100);
  await page.waitForFunction(() => window.pending.some(({ id }) => id === 'a'));
  await page.evaluate(() => window.finishRating());
  await page.waitForFunction(() => window.finishRatingRead || window.pending.some(({ id }) => id === 'c'));
  await page.evaluate(releasePhoto);
  await dialog.getByRole('status').filter({ hasText: 'b.jpg' }).waitFor();
  assert.equal(await dialog.getAttribute('aria-label'), 'a.jpg');
});

test('failed ratings stay put and a late response never advances past a manual swipe', async (t) => {
  const { page } = await openNarrowViewer(t, false, () => {
    window.ratingError = 'forbidden';
    window.cachedRating = 0;
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Review').click();
  await button('2 Stars').click();
  await page.getByRole('dialog', { name: 'b.jpg' }).getByRole('alert').filter({ hasText: 'permissions' }).waitFor();
  assert.ok(await button('Reject').isDisabled());
  assert.equal(await button('Undo').count(), 0);
  await page.evaluate(() => {
    window.ratingError = undefined;
    window.ratingReadError = 'not-owned';
  });
  await button('Retry').click();
  await page.getByRole('alert').filter({ hasText: 'your own photos' }).waitFor();
  assert.ok(await button('2 Stars').isDisabled());
  await page.evaluate(() => {
    window.ratingReadError = undefined;
    window.delayRating = true;
  });
  await button('Retry').click();
  await button('4 Stars').click();
  await page.waitForFunction(() => window.finishRating);
  assert.ok(await button('4 Stars').isDisabled());
  await page.mouse.move(80, 250);
  await page.mouse.down();
  await page.mouse.move(230, 250);
  await page.mouse.up();
  const swiped = page.getByRole('dialog', { name: 'a.jpg' });
  await swiped.waitFor();
  await page.evaluate(() => window.finishRating());
  await swiped.getByRole('status').filter({ hasText: 'b.jpg' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), [
    ['photos', 'b', 2],
    ['photos', 'b', 4],
  ]);
  await page.evaluate(() => {
    window.holdPhoto = 'b';
    window.dispatchEvent(new Event('irris-trim-memory'));
  });
  await swiped.getByRole('button', { name: 'b.jpg' }).click();
  await page.waitForFunction(() => [...window.delayed.values()].some(({ id }) => id === 'b'));
  assert.ok(await swiped.getByRole('button', { name: 'Undo' }).isVisible());
  await page.evaluate(releasePhoto);
  await page.getByRole('button', { name: '4 Stars', pressed: true }).waitFor();
});

for (const [width, bottom, scale] of [
  [320, 48, 125],
  [360, 24, 100],
]) {
  test('Kombi keeps the five viewer and selection targets aligned at ' + width + 'px', async (t) => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 640 }, hasTouch: true, isMobile: true });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom } });
    page.setDefaultTimeout(4500);
    await page.addInitScript(installBackend);
    await page.addInitScript(() => {
      window.language = 'de';
    });
    await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
    await page.addStyleTag({ content: 'html {font-size:' + scale + '% !important}' });
    const tap = (name) => page.getByRole('button', { name, exact: true }).tap();
    const check = async (second, third) => {
      const bar = page.locator('.bottom-bar:visible').filter({ hasText: 'Favorit' });
      await bar.waitFor();
      const buttons = bar.locator(':scope > button');
      assert.deepEqual(await buttons.allTextContents(), ['Favorit', second, third, 'Album', 'Mehr']);
      const bounds = await bar.boundingBox();
      assert.equal(bounds.y + bounds.height, 640 - bottom);
      if (scale === 100) assert.equal(bounds.height, 56);
      const positions = await buttons.evaluateAll((elements) =>
        elements.map((button) => {
          const { x, width, height } = button.getBoundingClientRect();
          return { x, width, height, clipped: button.scrollWidth > button.clientWidth };
        }),
      );
      for (const { x, width: w, height, clipped } of positions) {
        assert.ok(x >= 0 && x + w <= width && w >= 48 && height >= 48 && !clipped, JSON.stringify(positions));
      }
      assert.ok(Math.abs(positions[2].x + positions[2].width / 2 - width / 2) < 1);
      return positions.map(({ x, width }) => x + width / 2);
    };
    await tap('b.jpg');
    const slots = await check('Bewerten', 'Bearbeiten');
    await tap('Sichten');
    assert.deepEqual(await check('Ablehnen', 'Bearbeiten'), slots);
    await tap('Fertig');
    await page.evaluate(() => window.__handleAndroidBack());
    await longPress(page, page.getByRole('button', { name: 'b.jpg', exact: true }));
    assert.deepEqual(await check('Bewerten', 'Ablehnen'), slots);
  });
}

test('queued rating advances once, survives restart and syncs only on its Immich account', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.cachedRating = 2;
    window.testScope = sessionStorage.getItem('scope') ?? 'photos';
    window.reconnected = window.testScope !== 'photos';
    if (!window.reconnected) window.ratings.b = 2;
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const mark = (name) => dialog.getByRole('img', { name, exact: true });
  const pending = dialog.getByRole('status').filter({ hasText: 'Pending sync' });
  await mark('2 Stars').waitFor();
  await button('Review').click();
  await button('5 Stars').click();
  await page.getByRole('dialog', { name: 'c.jpg' }).waitFor();
  await pending.filter({ hasText: 'b.jpg' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), []);
  await page.evaluate(() => sessionStorage.setItem('scope', 'other'));
  await page.reload();
  await button('b.jpg').click();
  await mark('No Rating').waitFor();
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), []);
  await page.evaluate(() => sessionStorage.removeItem('scope'));
  await page.reload();
  await button('b.jpg').click();
  await mark('5 Stars').waitFor();
  await pending.waitFor();
  await button('Review').click();
  await page.evaluate(() => {
    window.reconnected = true;
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(() => window.ratings.b === 5);
  await pending.waitFor({ state: 'detached' });
  await page.getByRole('dialog', { name: 'b.jpg' }).getByRole('button', { name: '5 Stars', pressed: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), [['photos', 'b', 5]]);
  await button('Done').click();
  await button('Close').click();
  await button('b.jpg').click();
  await mark('5 Stars').waitFor();
});

test('reviewing a stack targets the displayed version and never its neighbor in the gallery', async (t) => {
  const { page } = await openNarrowViewer(t, false, () => {
    window.stacked = true;
  });
  const button = (name) => page.getByRole('dialog').getByRole('button', { name, exact: true });
  await button('Stack').click();
  await button('y.jpg').click();
  await button('Review').click();
  await button('3 Stars').click();
  await page.getByRole('dialog', { name: 'z.jpg' }).waitFor();
  await button('Undo').click();
  await button('Reject').click();
  await button('Done').click();
  await page.getByRole('dialog', { name: 'z.jpg' }).getByRole('img', { name: 'Rejected' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), [
    ['photos', 'y', 3],
    ['photos', 'y', 0],
    ['photos', 'z', -1],
  ]);
});

for (const [width, height, bottom] of [
  [320, 640, 24],
  [320, 640, 48],
  [800, 360, 24],
  [580, 320, 48],
]) {
  test('review at ' + width + '×' + height + ' with 125% type and ' + bottom + 'px navigation inset', async (t) => {
    const { page } = await openNarrowViewer(t, false, () => {
      window.language = 'de';
    });
    await page.setViewportSize({ width, height });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom } });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '125%';
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const image = page.getByAltText('b.jpg', { exact: true });
    await image.evaluate((img) => img.decode());
    const edit = await button('Bild bearbeiten').boundingBox();
    await button('Sichten').click();
    const targets = [
      button('Favorit'),
      button('Ablehnen'),
      button('Bild bearbeiten'),
      button('Mehr'),
      button('Fertig'),
      page.getByRole('switch', { name: 'Automatisch weiter' }),
      ...['1 Stern', '2 Sterne', '3 Sterne', '4 Sterne', '5 Sterne'].map(button),
    ];
    targets.push(page.getByRole('dialog').getByRole('button', { name: 'b.jpg' }));
    for (const target of targets) {
      const rect = await target.boundingBox();
      assert.ok(rect && rect.width >= 48 && rect.height >= 48, String(target));
      assert.ok(rect.x >= 0 && rect.x + rect.width <= width, String(target));
      assert.ok(rect.y >= 24 && rect.y + rect.height <= height - bottom, String(target));
      assert.ok(await target.evaluate((button) => button.scrollWidth <= button.clientWidth), String(target));
    }
    assert.deepEqual(await button('Bild bearbeiten').boundingBox(), edit);
    const photo = await image.boundingBox();
    const header = await page.locator('.viewer-header').boundingBox();
    const controls = await page.locator('.viewer-actions').boundingBox();
    assert.ok(Math.abs(2 * photo.y + photo.height - header.y - header.height - controls.y) < 1);
    await button('Bild bearbeiten').click();
    const editor = page.getByRole('dialog', { name: 'Bild bearbeiten' });
    await editor.getByRole('status').waitFor();
    await editor.getByRole('button', { name: 'Abbrechen' }).click();
    assert.deepEqual(await image.boundingBox(), photo);
  });
}

test('rating undo survives a denied photo after automatic advance', async (t) => {
  const { page } = await openNarrowViewer(t, false);
  const btn = (name) => page.getByRole('button', { name, exact: true });
  await btn('Review').click();
  await page.evaluate(() => {
    window.delayRating = true;
  });
  await btn('3 Stars').click();
  await page.waitForFunction(() => window.finishRating);
  await page.evaluate(() => {
    window.readError = window.ratingReadError = 'forbidden';
    window.finishRating();
  });
  const next = page.getByRole('dialog', { name: 'c.jpg' });
  await next.getByRole('alert').filter({ hasText: 'permissions' }).waitFor();
  await page.evaluate(() => {
    window.readError = window.ratingReadError = undefined;
    window.delayRating = false;
  });
  await next.getByRole('button', { name: 'Undo' }).click();
  await page.waitForFunction(() => window.ratingWrites.length === 2);
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), [
    ['photos', 'b', 3],
    ['photos', 'b', 0],
  ]);
});

test('a rejected queued favorite remains visible when its photo is gone from the gallery', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.cachedFavorite = false;
    window.failures = { b: 'changed' };
  });
  await dialog.getByRole('button', { name: 'Favorite' }).click();
  await dialog.getByRole('status').filter({ hasText: 'Pending sync' }).waitFor();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.evaluate(() => {
    window.removedId = 'b';
    window.reconnected = true;
    window.dispatchEvent(new Event('online'));
  });
  await page.getByRole('button', { name: 'b.jpg', exact: true }).waitFor({ state: 'hidden' });
  await page.getByRole('alert').filter({ hasText: 'b.jpg' }).waitFor();
});

test('unrecognizable photo blocks writes until retry decodes a real image', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.corrupt = true;
  });
  await dialog.getByAltText('b.jpg').waitFor();
  await swipePhoto(page, -100);
  await dialog.getByRole('alert').filter({ hasText: 'Photo unavailable' }).waitFor();
  for (const name of ['Rate', 'Favorite', 'More']) {
    assert.equal(await dialog.getByRole('button', { name, exact: true, disabled: false }).count(), 0);
  }
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), []);
  await page.evaluate(() => {
    window.corrupt = false;
  });
  await dialog.getByRole('button', { name: /retry/i }).click();
  await dialog.getByAltText('c.jpg').waitFor();
  await dialog.getByRole('button', { name: 'Favorite' }).click();
  await dialog.getByRole('button', { name: 'Favorite', pressed: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => [...window.favorites]), ['c']);
});

test('declining a metered original keeps the zoomed preview and downloads no bytes', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.metered = true;
  });
  await dialog.getByAltText('b.jpg').waitFor();
  await dialog.getByRole('button', { name: 'Zoom In' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(await page.evaluate(() => window.actions), []);
  await dialog.getByRole('button', { name: 'Reset Zoom' }).waitFor();
  assert.deepEqual(await dialog.evaluate(visiblePixel), [0, 128, 0]);
});

test('a queued rating already on the server is acknowledged without another write', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => { window.cachedRating = 3; });
  await dialog.getByRole('button', { name: 'Review' }).click();
  await dialog.getByRole('button', { name: '5 Stars' }).click();
  const pending = dialog.getByRole('status').filter({ hasText: 'Pending sync' });
  await pending.waitFor();
  await page.evaluate(() => {
    window.ratings.b = 5;
    window.reconnected = true;
    window.dispatchEvent(new Event('online'));
  });
  await pending.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), []);
});

test('divergent ratings survive cancelling the comparison while independent favorite syncs', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.cachedFavorite = false;
    window.cachedRating = 3;
  });
  const button = (name) => page.getByRole('button', {name,exact:true});
  await button('Favorite').click();
  await dialog.getByRole('status').filter({ hasText: 'Pending sync' }).waitFor();
  await button('Review').click();
  await button('5 Stars').click();
  await page.getByRole('dialog',{name:'c.jpg'}).waitFor();
  await button('Done').click();
  await button('Close').click();
  await page.evaluate(()=>{
    window.ratings.b=2;
    window.reconnected=true;
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(()=>window.favorites.has('b'));
  await button('Menu').click();
  await page.getByRole('dialog',{name:'Menu'}).getByText('test',{exact:true}).click();
  const open = page.getByRole('button',{name:/Different ratings/});
  await open.click();
  const comparison=page.getByRole('dialog',{name:'Choose rating'});
  await comparison.getByRole('button',{name:'Immich · 2 Stars'}).waitFor();
  await comparison.getByRole('button',{name:'Back'}).click();
  await open.click();
  assert.deepEqual(await page.evaluate(()=>window.ratingWrites),[]);
  await comparison.getByRole('button',{name:'This device · 5 Stars'}).click();
  await comparison.getByRole('button',{name:'Use rating'}).click();
  await open.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>window.ratingWrites),[['photos','b',5]]);
  assert.deepEqual(await page.evaluate(()=>[...window.favorites]),['b']);
});

test('the two-column versions picker marks the current member and restores outer review', async (t) => {
  const { page, dialog } = await openNarrowViewer(t,false,()=>{window.stacked=true;});
  const button = name => dialog.getByRole('button',{name,exact:true});
  await button('Review').click();
  await button('Stack').click();
  await dialog.getByRole('heading',{name:'Versions'}).waitFor();
  const current = button('b.jpg');
  assert.equal(await current.getAttribute('aria-pressed'),'true');
  assert.ok((await current.boundingBox()).x>(await button('x.jpg').boundingBox()).x);
  await button('y.jpg').click();
  await button('Done').click();
  await button('Leave stack').click();
  await page.getByRole('dialog',{name:'b.jpg'}).waitFor();
  await button('Done').waitFor();
  await swipePhoto(page,-120);
  await page.getByRole('dialog',{name:'c.jpg'}).waitFor();
});

test('Android Back fits a zoomed version, leaves its stack, ends review, then closes the viewer', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.stacked = true;
  });
  const button = (name) => dialog.getByRole('button', { name, exact: true });
  const back = async () => assert.equal(await page.evaluate(() => window.__handleAndroidBack()), true);
  await button('Review').click();
  await button('Stack').click();
  await button('y.jpg').click();
  await button('Zoom In').click();
  await back();
  await page.getByRole('dialog', { name: 'y.jpg' }).waitFor();
  await button('Zoom In').waitFor();
  await back();
  await page.getByRole('dialog', { name: 'b.jpg' }).waitFor();
  await button('Done').waitFor();
  await back();
  await button('Review').waitFor();
  await back();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__handleAndroidBack()), false);
});

test('rapid Android Back consumes each layer once and tab changes add no history', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, false, () => {
    window.stacked = true;
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const press = (count) => page.evaluate((n) => Array.from({ length: n }, () => window.__handleAndroidBack()), count);
  await button('Review').click();
  await dialog.getByRole('button', { name: 'Stack', exact: true }).click();
  await dialog.getByRole('button', { name: 'y.jpg', exact: true }).click();
  await button('Zoom In').click();
  await dialog.getByRole('button', { name: 'Metadata', exact: true }).click();
  assert.deepEqual(await press(6), [true, true, true, true, true, false]);
  await dialog.waitFor({ state: 'detached' });
  await button('b.jpg').press('Shift+Space');
  await page.getByRole('button', { name: 'b.jpg', exact: true, pressed: true }).waitFor();
  assert.deepEqual(await press(2), [true, false]);
  await button('Library').click();
  await button('Search').click();
  assert.deepEqual(await press(2), [true, false]);
  await button('Library').click();
  assert.deepEqual(await press(2), [true, false]);
  await button('b.jpg').waitFor();
});

test('a deleted rating target is named once after an account switch and later ratings still sync', async (t) => {
  const { page, dialog } = await openNarrowViewer(t, true, () => {
    window.cachedRating = 2;
    window.testScope = sessionStorage.getItem('scope') ?? 'photos';
    window.reconnected = !!sessionStorage.getItem('scope');
    // On reconnect, a byte-identical copy survives under a different ID.
    window.checksums = { a: (window.reconnected ? 'b' : 'a').repeat(40), b: 'b'.repeat(40), c: 'c'.repeat(40) };
    window.ratings.c ??= 2;
    if (window.reconnected) window.removedId = 'b';
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Review').click();
  await button('5 Stars').click();
  await page.getByRole('dialog', { name: 'c.jpg' }).waitFor();
  await dialog.getByRole('status').filter({ hasText: 'b.jpg' }).waitFor();
  await button('3 Stars').click();
  await dialog.getByRole('status').filter({ hasText: 'c.jpg' }).waitFor();
  await page.evaluate(() => sessionStorage.setItem('scope', 'other'));
  await page.reload();
  await button('a.jpg').waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), []);
  await page.evaluate(() => sessionStorage.setItem('scope', 'photos'));
  await page.reload();
  const notice = page.getByRole('alert').filter({ hasText: 'Could not sync rating' });
  await notice.filter({ hasText: 'b.jpg' }).waitFor();
  await page.waitForFunction(() => window.ratings.c === 3);
  assert.equal(await notice.count(), 1);
  assert.deepEqual(await page.evaluate(() => window.deletedChecks), [['photos', 'b', 'b'.repeat(40), null]]);
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), [['photos', 'c', 3]]);
  await page.reload();
  await button('c.jpg').click();
  await dialog.getByRole('img', { name: '3 Stars' }).waitFor();
  await button('Close').click();
  assert.equal(await notice.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), []);
  assert.equal(await page.evaluate(() => window.deletedChecks), undefined);
});
