// With Vite running, run node --test tests/browser/editorSelection.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const size = { width: 100, height: 75 };
  const items = ['a', 'b'].map((id) => ({
    ...size,
    id,
    originalFileName: id + '.jpg',
    fileCreatedAt: '2026-01-01T10:00:00Z',
    version: '1',
  }));
  window.saves = [];
  let callback = 0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return { serverUrl: 'https://immich.example.org', cached: null };
        case 'mobile_immich_connect':
          return { items, scope: 'photos', more: false, userName: 'test', version: '1' };
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: 'en' };
        case 'mobile_immich_open':
          await new Promise((resolve) => {
            window.finishDownload = resolve;
          });
          return {
            path: '/photos/' + args.selection.assetId + '.jpg',
            assetId: args.selection.assetId,
            offline: false,
          };
        case 'calculate_auto_adjustments':
          return { exposure: 2 };
        case 'load_metadata':
          return { adjustments: { exposure: 0.75 } };
        case 'load_image':
          await new Promise((resolve) => {
            window.finishLoad = resolve;
          });
          return { ...size, is_raw: false };
        case 'save_metadata_and_update_thumbnail':
          window.saves.push(args.adjustments.exposure);
          return;
        case 'apply_adjustments':
        case 'mobile_immich_thumbnail': {
          if (command === 'apply_adjustments' && !window.finishRender)
            await new Promise((resolve) => {
              window.finishRender = resolve;
            });
          const canvas = Object.assign(document.createElement('canvas'), size);
          const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg'));
          return args.isInteractive ? new Blob([new ArrayBuffer(24), jpeg]).arrayBuffer() : jpeg.arrayBuffer();
        }
        default:
          return [];
      }
    },
  };
}

async function open(t) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('a.jpg').tap();
  await page.getByAltText('a.jpg').evaluate((img) => img.decode());
  await button('Edit Image').tap();
  await page.waitForFunction(() => !!window.finishDownload);
  return { page, button };
}

test('tool search stays open and focused across download, preparation and first editable image', async (t) => {
  const { page, button } = await open(t);
  const photo = page.getByRole('dialog', { name: 'Edit Image' }).locator('img').first();
  const bounds = await photo.boundingBox();
  await button('Auto Adjust').tap();
  await button('Tools').tap();
  const search = page.getByRole('searchbox');
  await search.fill('expos');
  await page.evaluate(() => document.documentElement.style.setProperty('--ime-bottom', '280px'));
  const picker = page.getByRole('dialog', { name: 'Tools' });
  await picker.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
  const result = await button('Exposure').boundingBox();
  assert.deepEqual(await photo.boundingBox(), bounds);
  await page.evaluate(() => window.finishDownload());
  await page.waitForFunction(() => !!window.finishLoad);
  assert.equal(await search.inputValue(), 'expos');
  await page.evaluate(() => window.finishLoad());
  await page.waitForFunction(() => !!window.finishRender);
  await page.evaluate(() => window.finishRender());
  await page.getByText('Preparing image…', { exact: true }).first().waitFor({ state: 'hidden' });
  assert.equal(await search.inputValue(), 'expos');
  assert.ok(await search.evaluate((input) => input === document.activeElement));
  assert.deepEqual(await button('Exposure').boundingBox(), result);
  await button('Exposure').tap();
  await page.getByRole('slider', { name: 'Exposure', disabled: false }).waitFor();
  assert.equal(await page.getByRole('slider', { name: 'Exposure' }).getAttribute('aria-valuenow'), '0.75');
});

test('the Android keyboard lifts the search and results without moving the editor photo', async (t) => {
  const { page, button } = await open(t);
  const photo = page.getByRole('dialog', { name: 'Edit Image' }).locator('img').first();
  const bounds = await photo.boundingBox();
  await button('Tools').tap();
  const search = page.getByRole('searchbox');
  const picker = page.getByRole('dialog', { name: 'Tools' });
  await picker.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
  const initial = await search.boundingBox();
  const status = page.getByRole('status', { includeHidden: true }).filter({ hasText: 'Loading original' });

  await search.fill('expos');
  await page.evaluate(() => document.documentElement.style.setProperty('--ime-bottom', '280px'));
  const badge = await status.boundingBox();
  const sheet = await picker.boundingBox();
  assert.ok(badge.y >= 56 && badge.y + badge.height <= sheet.y);
  assert.equal(sheet.y + sheet.height, 480);
  const hit = await button('Exposure').boundingBox();
  assert.ok((await search.boundingBox()).y < hit.y);
  assert.ok(hit.y + hit.height <= page.viewportSize().height - 280);
  assert.deepEqual(await photo.boundingBox(), bounds);
  await page.evaluate(() => document.documentElement.style.setProperty('--ime-bottom', '0px'));
  assert.deepEqual(await search.boundingBox(), initial);
  assert.equal(await search.inputValue(), 'expos');
  await page.setViewportSize({ width: 780, height: 312 });
  await page.evaluate(() => document.documentElement.style.setProperty('--ime-bottom', '215px'));
  const label = await button('Exposure').locator('span').boundingBox();
  assert.ok(label.y + label.height <= 312 - 215);
  await button('Exposure').tap();
  await page.getByRole('slider', { name: 'Exposure', disabled: true }).waitFor();
});

test('only the final tool starts with the saved image values and can commit a real change', async (t) => {
  const { page, button } = await open(t);
  assert.ok(await button('Export').isDisabled());
  await button('Looks').tap();
  await page.getByRole('heading', { name: 'Looks' }).waitFor();
  assert.ok(await button('Confirm').isDisabled());
  await button('Cancel').tap();
  await button('Curves').tap();
  await button('Tools').tap();
  await page.getByRole('searchbox').fill('expos');
  await button('Exposure').tap();
  const ruler = page.getByRole('slider', { name: 'Exposure' });
  assert.ok(await ruler.isDisabled());
  await page.evaluate(() => window.finishDownload());
  await page.waitForFunction(() => !!window.finishLoad);
  await page.evaluate(() => window.finishLoad());
  await page.waitForFunction(() => !!window.finishRender);
  assert.ok(await button('Confirm').isDisabled());
  assert.ok(await ruler.isDisabled());
  const { x, y, height } = await ruler.boundingBox();
  await page.mouse.move(x + 80, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + 200, y + height / 2);
  await page.mouse.up();
  await ruler.dispatchEvent('keydown', { key: 'End' });
  assert.deepEqual(await page.evaluate(() => window.saves), []);
  await page.evaluate(() => window.finishRender());
  await page.getByRole('slider', { name: 'Exposure', disabled: false }).waitFor();
  assert.equal(await ruler.getAttribute('aria-valuenow'), '0.75');
  await ruler.press('ArrowRight');
  await button('Confirm').tap();
  await button('Tools').waitFor();
  assert.deepEqual(await page.evaluate(() => window.saves), [0.76]);
});

test('cancel keeps only the saved shortcut order for the next photo', async (t) => {
  const { page, button } = await open(t);
  await button('Tools').tap();
  await button('Tool order').tap();
  await button('Custom').tap();
  await button('Move up Exposure').tap();
  await button('Confirm').tap();
  await button('Tool order').waitFor();
  await page.getByRole('dialog', { name: 'Edit Image' }).getByRole('button', { name: 'Close', exact: true }).tap();
  await button('Exposure').tap();
  await page.getByRole('dialog', { name: 'Edit Image' }).getByRole('button', { name: 'Close', exact: true }).tap();
  await button('Edit Image').waitFor();
  await button('Close').tap();
  await button('b.jpg').tap();
  await button('Edit Image').tap();
  const first = page.locator('.editor-shortcuts button').first();
  assert.equal(await first.innerText(), 'Exposure');
  await first.tap();
  await button('Cancel').tap();
  await page.evaluate(() => window.finishDownload());
  await page.waitForFunction(() => !!window.finishLoad);
  await page.evaluate(() => window.finishLoad());
  await page.waitForFunction(() => !!window.finishRender);
  await page.evaluate(() => window.finishRender());
  await page.getByRole('button', { name: 'Export', disabled: false }).waitFor();
  assert.equal(await page.getByRole('slider').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.saves), []);
});

test('Back dismisses gesture help, clears a preselected tool, then returns to the same photo', async (t) => {
  const { page, button } = await open(t);
  const back = () => page.evaluate(() => window.dispatchEvent(new Event('mobile-back', { cancelable: true })));
  await button('Exposure').tap();
  await button('Gestures').tap();
  await page.getByRole('dialog', { name: 'Gestures' }).waitFor();
  await back();
  await page.getByRole('slider', { name: 'Exposure', disabled: true }).waitFor();
  await back();
  await button('Exposure').waitFor();
  await back();
  await button('Edit Image').waitFor();
  await page.getByAltText('a.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.saves), []);
});

test('Android Back hides the keyboard before tools, editor and viewer even on rapid presses', async (t) => {
  const { page, button } = await open(t);
  await button('Tools').tap();
  const search = page.getByRole('searchbox');
  await search.fill('expos');
  await page.evaluate(() => document.documentElement.style.setProperty('--ime-bottom', '280px'));
  assert.equal(await page.evaluate(() => window.__handleAndroidBack()), true);
  assert.equal(await search.inputValue(), 'expos');
  assert.equal(await search.evaluate((input) => input === document.activeElement), false);
  await page.evaluate(() => document.documentElement.style.setProperty('--ime-bottom', '0px'));
  const presses = await page.evaluate(() => Array.from({ length: 4 }, () => window.__handleAndroidBack()));
  assert.deepEqual(presses, [true, true, true, false]);
  await button('a.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.saves), []);
});
