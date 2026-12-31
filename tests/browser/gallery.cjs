// With Vite running and Playwright + Chromium installed, run node --test tests/browser/gallery.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend(mode) {
  const large = mode === true || mode === 'slow';
  const hashes = mode === 'hashes';
  const paged = mode === 'paged' || mode === 'reconnect' || hashes;
  const items = Array.from({ length: large ? 20000 : hashes ? 400 : 90 }, (_, i) => ({
    id: String(i),
    originalFileName: i + '.jpg',
    fileCreatedAt: new Date(Date.UTC(2026, 0, 31 - Math.floor(i / 12))).toISOString(),
    width: 100,
    height: 100,
    version: '1',
    thumbhash: null,
  }));
  if (hashes) {
    const bytes = atob('G502RycI9wiIh4hwj3CI+AiIgIAICIgA');
    const ids = new Map();
    items.forEach((item, i) => {
      item.fileCreatedAt = items[0].fileCreatedAt;
      item.thumbhash =
        i === 1 ? null : i === 2 ? 'AAAAAAAA' : btoa(bytes.slice(0, -2) + String.fromCharCode(i >> 8, i % 256));
      ids.set(item.thumbhash, i);
    });
    const decode = window.atob;
    window.decoded = [];
    window.atob = (hash) => {
      if (ids.has(hash)) window.decoded.push(ids.get(hash));
      return decode(hash);
    };
  }
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
  const thumbnail = new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
  const delayed = hashes && new Promise((resolve) => (window.finishThumbnails = resolve));
  window.requested = [];
  let active = 0;
  window.peak = 0;
  let callback = 0;
  const locals =
    large || paged
      ? Array.from({ length: 300 }, (_, i) => ({ path: '/photos/local-' + i + '.jpg', modified: 1500000000 - i }))
      : [];
  const timeline = {
    items: paged ? items.slice(0, 48) : items,
    scope: 'photos',
    more: paged,
    userName: 'test',
    version: '1',
    offline: false,
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return { serverUrl: 'https://immich.example.org', cached: paged ? { ...timeline, offline: true } : null };
        case 'mobile_immich_connect':
          if (!paged) return timeline;
          return new Promise((resolve) => {
            window.refreshTimeline = () =>
              resolve({
                ...timeline,
                items: [
                  { ...items[0], id: 'new', originalFileName: 'new.jpg', fileCreatedAt: '2026-02-01T10:00:00Z' },
                  ...items.slice(0, 47),
                ],
              });
          });
        case 'mobile_immich_scan':
          return mode === 'paged' ? false : undefined;
        case 'mobile_immich_page':
          if (args.pages) {
            window.refreshedPages = args.pages;
            const newest = {
              ...items[0],
              id: 'new',
              originalFileName: 'new.jpg',
              fileCreatedAt: '2026-02-01T10:00:00Z',
            };
            const batch = Array.from({ length: 100 }, (_, i) => ({
              ...newest,
              id: 'batch-' + i,
              originalFileName: 'batch-' + i + '.jpg',
            }));
            window.indexed = [newest, ...batch, ...items];
            return { items: window.indexed.slice(0, args.pages * 48), more: true };
          }
          if (window.indexed) {
            window.lastPage = args.page;
            return {
              items: window.indexed.slice((args.page - 1) * 48, args.page * 48),
              more: args.page * 48 < window.indexed.length,
            };
          }
          return { items: items.slice(48), more: false };
        case 'list_images_recursive':
          return locals;
        case 'mobile_immich_months':
          return large ? ['2026-01', '2025-12'] : [];
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: 'en' };
        case 'mobile_immich_thumbnail':
          window.requested.push(args.assetId);
          if (delayed) await delayed;
          if (mode === 'reconnect' && args.assetId === '1' && !window.failOfflineRead) {
            return new Promise((_, reject) => {
              window.failOfflineRead = () => reject('offline');
            });
          }
          if (mode === 'slow') {
            window.peak = Math.max(window.peak, ++active);
            await new Promise((resolve) => setTimeout(resolve, 30));
            active--;
          }
          return thumbnail;
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

test('Photos labels the current days and uses the year only for older photos', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.clock.setFixedTime(new Date('2026-01-31T12:00:00Z'));
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.getByRole('heading', { name: 'Today' }).waitFor();
  await page.getByRole('heading', { name: 'Yesterday' }).waitFor();
  await page.getByRole('button', { name: '24.jpg', exact: true }).scrollIntoViewIfNeeded();
  await page.getByRole('heading', { name: 'January 29', exact: true }).waitFor();
});

test('Photos paints nearby thumbnails beyond the screen and moves the buffer when scrolling', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const photo = (id) => page.getByRole('button', { name: id + '.jpg', exact: true });
  await photo(0).waitFor();
  const waitForBuffer = () =>
    page.waitForFunction(() => {
      const painted = [...document.querySelectorAll('button canvas')].filter(
        (tile) =>
          tile.getBoundingClientRect().top >= innerHeight && tile.getContext('2d').getImageData(0, 0, 1, 1).data[3],
      );
      return painted.length >= 3;
    });
  await waitForBuffer();
  await page.waitForFunction(() => window.requested.includes('45'));
  assert.equal(await page.evaluate(() => window.requested.includes('89')), false);
});

test('slow downloads prioritize visible photos on jumps and reverse the three-screen buffer', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend, 'slow');
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.waitForFunction(() => window.requested.length >= 4);
  const grid = page.locator('div.touch-pan-y').first();
  await grid.evaluate((el) => (el.scrollTop = 7200));
  await page.waitForFunction(() => window.requested.some((id) => Number(id) > 100));
  const first = await page.evaluate(() => window.requested.find((id) => Number(id) > 100));
  const tile = await page.locator(`[data-remote="${first}"]`).boundingBox();
  assert.ok(tile && tile.y + tile.height > 0 && tile.y < 720, 'on-screen before speculative');
  await page.waitForFunction(() => window.requested.includes('209'));
  assert.equal(await page.evaluate(() => window.requested.includes('140')), false);
  await grid.evaluate((el) => (el.scrollTop = 6000));
  await page.waitForFunction(() => window.requested.includes('105'));
  assert.equal(await page.evaluate(() => window.peak), 4);
  assert.equal(await page.evaluate(() => window.requested.filter((id) => id === '165').length), 1);
});

async function largeGallery(t) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date('2027-01-01T12:00:00Z'));
  await page.addInitScript(installBackend, true);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.locator('button[aria-label="0.jpg"]').waitFor();
  return page;
}

test('the timeline frees the photo edge when idle, returns on scroll and stays visible while dragging', async (t) => {
  const page = await largeGallery(t);
  page.setDefaultTimeout(6000);
  const rail = page.getByRole('slider');
  await rail.waitFor();
  const idle = () =>
    page.waitForFunction(() => {
      const style = getComputedStyle(document.querySelector('input[type="range"]'));
      return style.opacity === '0' && style.pointerEvents === 'none';
    });
  const visible = () =>
    page.waitForFunction(() => {
      const style = getComputedStyle(document.querySelector('input[type="range"]'));
      return Number(style.opacity) > 0 && style.pointerEvents !== 'none';
    });
  await idle();
  const grid = page.locator('div.touch-pan-y').first();
  // A swipe at the top cannot change scrollTop, just like a month that fits on one screen.
  const session = await page.context().newCDPSession(page);
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 180, y: 300 }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 180, y: 400 }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.equal(await grid.evaluate((el) => el.scrollTop), 0);
  await visible();
  await idle();
  await grid.evaluate((el) => (el.scrollTop = 500));
  await visible();
  const { x, y, width, height } = await rail.boundingBox();
  assert.ok(width >= 48);
  await page.mouse.move(x + width - 12, y + 8);
  await page.mouse.down();
  await page.mouse.move(x + width - 12, y + height - 8);
  await page.getByText('December 2025', { exact: true }).waitFor();
  await page.waitForTimeout(2000);
  assert.equal(await rail.evaluate((el) => getComputedStyle(el).opacity), '1');
  await page.mouse.up();
  await page.getByRole('heading', { name: 'December 31, 2025' }).waitFor();
  await idle();
  await rail.press('Home');
  await page.getByRole('heading', { name: 'January 31, 2026' }).waitFor();
});

test('swiping or pinching a photo before the hold scrolls or zooms without starting selection', async (t) => {
  const page = await largeGallery(t);
  const session = await page.context().newCDPSession(page);
  const photo = page.getByRole('button', { name: '1.jpg', exact: true });
  const { y, width, height } = await photo.boundingBox();
  const middle = y + height / 2;
  const touch = (type, ...touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
  await touch('touchStart', { x: 180, y: middle });
  await touch('touchMove', { x: 180, y: middle - 80 });
  await page.waitForTimeout(500);
  await touch('touchEnd');
  const scrolled = await photo.boundingBox();
  assert.ok(scrolled.y < y);
  assert.equal(await photo.getAttribute('aria-pressed'), null);

  const row = scrolled.y + height / 2;
  await touch('touchStart', { x: 135, y: row });
  await touch('touchStart', { x: 135, y: row }, { x: 225, y: row });
  await touch('touchMove', { x: 60, y: row }, { x: 300, y: row });
  await page.waitForTimeout(500);
  await touch('touchEnd');
  assert.ok((await photo.boundingBox()).width > width);
  assert.equal(await photo.getAttribute('aria-pressed'), null);
});

test('20,000 photos keep a bounded grid across fast scrolls, month jumps, viewer and selection', async (t) => {
  const page = await largeGallery(t);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const bounded = async () => assert.ok((await page.locator('button[aria-label$=".jpg"]').count()) < 100);
  await bounded();
  const grid = page.locator('div.touch-pan-y').first();
  await page.getByRole('slider').waitFor();
  assert.equal(await grid.evaluate((el) => getComputedStyle(el).scrollbarWidth), 'none');
  await grid.evaluate((el) => {
    for (const fraction of [0.8, 0.1, 0.6, 1]) el.scrollTop = el.scrollHeight * fraction;
  });
  await button('local-299.jpg').waitFor();
  await bounded();
  await page.getByRole('slider').press('End');
  await page.getByRole('heading', { name: 'December 31, 2025' }).waitFor();
  const anchor = button('372.jpg');
  const before = await anchor.boundingBox();
  assert.ok(before.y > 0 && before.y < 240);
  await anchor.click();
  await page.getByRole('dialog').waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('mobile-back', { cancelable: true })));
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal((await anchor.boundingBox()).y, before.y);
  await bounded();
  await grid.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await button('local-299.jpg').press('Shift+Space');
  assert.equal(await grid.evaluate((el) => getComputedStyle(el).scrollbarWidth), 'none');
  assert.equal(await page.getByRole('slider').count(), 0);
  await grid.evaluate((el) => (el.scrollTop = 0));
  await button('0.jpg').click();
  assert.equal(await button('local-299.jpg').count(), 0);
  await grid.evaluate((el) => (el.scrollTop = el.scrollHeight));
  assert.equal(await button('local-299.jpg').getAttribute('aria-pressed'), 'true');
});

test('older local imports do not block paging and a newer upload keeps the cached page anchored', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  await page.addInitScript(installBackend, 'paged');
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('0.jpg').waitFor();
  const grid = page.locator('div.touch-pan-y').first();
  await grid.evaluate((el) => (el.scrollTop = 1750));
  const anchor = button('48.jpg');
  await anchor.waitFor();
  await anchor.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForFunction(() => !!window.refreshTimeline);
  const before = await anchor.boundingBox();
  await page.evaluate(() => window.refreshTimeline());
  await page
    .getByRole('status')
    .filter({ hasText: /offline/i })
    .waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.lastPage === 4, undefined, { timeout: 3000 });
  assert.equal(await page.evaluate(() => window.refreshedPages), 2);
  assert.ok(Math.abs((await anchor.boundingBox()).y - before.y) < 1);
  await grid.evaluate((el) => (el.scrollTop = 0));
  await button('new.jpg').waitFor();
});

test('an offline miss arriving after reconnect retries the visible thumbnail', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend, 'reconnect');
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.waitForFunction(() => window.failOfflineRead && window.refreshTimeline);
  await page.evaluate(() => window.refreshTimeline());
  await page.getByRole('button', { name: 'new.jpg' }).waitFor();
  await page.evaluate(() => window.failOfflineRead());
  await page.waitForFunction(
    () => document.querySelector('[data-remote="1"] canvas')?.getContext('2d').getImageData(0, 0, 1, 1).data[3],
  );
  assert.equal(await page.evaluate(() => window.requested.filter((id) => id === '1').length), 2);
});

test('offline ThumbHashes prepare six screens beyond mounted tiles, reverse and yield to sharp thumbnails', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend, 'hashes');
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const tile = (id) => page.locator(`[data-remote="${id}"]`);
  await page.waitForFunction(() => window.decoded.includes(90));
  assert.equal(await tile(90).count(), 0);
  assert.equal(await page.evaluate(() => window.decoded.includes(120)), false);
  await tile(0).locator('img').waitFor();
  assert.equal(await tile(1).locator('img').count(), 0);
  assert.equal(await tile(2).locator('img').count(), 0);
  const before = await tile(0).boundingBox();
  assert.equal(await page.evaluate(() => window.requested.includes('90')), false);
  await page.evaluate(() => window.finishThumbnails());
  await tile(0).locator('img').waitFor({ state: 'detached' });
  assert.deepEqual(await tile(0).boundingBox(), before);
  const grid = page.locator('div.touch-pan-y').first();
  await grid.evaluate((el) => (el.scrollTop = 10000));
  await page.waitForFunction(() => window.decoded.includes(330));
  assert.equal(await page.evaluate(() => window.decoded.includes(155)), false);
  await grid.evaluate((el) => (el.scrollTop = 9300));
  await page.waitForFunction(() => window.decoded.includes(155));
});
