// With Vite running and Playwright + Chromium installed, run node --test tests/browser/gallery.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend(mode) {
  const large = mode === true || mode === 'slow';
  const paged = mode === 'paged' || mode === 'reconnect';
  const items = Array.from({ length: large ? 20000 : 90 }, (_, i) => ({
    id: String(i),
    originalFileName: i + '.jpg',
    fileCreatedAt: new Date(Date.UTC(2026, 0, 31 - Math.floor(i / 12))).toISOString(),
    width: 100,
    height: 100,
    version: '1',
    thumbhash: null,
  }));
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
  const thumbnail = new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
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
            return { items: [newest, ...items].slice(0, args.pages * 48), more: args.pages === 1 };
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

test('20,000 photos keep a bounded grid across fast scrolls, month jumps, viewer and selection', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(15000);
  await page.addInitScript(installBackend, true);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.locator('button[aria-label="0.jpg"]').waitFor();
  const bounded = async () => assert.ok((await page.locator('button[aria-label$=".jpg"]').count()) < 100);
  await bounded();
  const grid = page.locator('div.touch-pan-y').first();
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
  await grid.evaluate((el) => (el.scrollTop = 0));
  await button('Select items').click();
  await button('local-0.jpg').click();
  await grid.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await button('local-299.jpg').click();
  assert.equal(await button('local-0.jpg').count(), 0);
  await grid.evaluate((el) => (el.scrollTop = 0));
  assert.equal(await button('local-0.jpg').getAttribute('aria-pressed'), 'true');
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
  await page.waitForFunction(() => window.refreshedPages);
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
