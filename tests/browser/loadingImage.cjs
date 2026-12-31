const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend(color) {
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
          ctx.fillStyle = color ? 'red' : 'white';
          ctx.fillRect(0, 0, 100, 75);
          ctx.fillStyle = 'black';
          for (let x = 0; x < 100; x += 2) ctx.fillRect(x, 0, 1, 75);
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
        }
        case 'mobile_immich_open':
          window.report = (percent) => args.progress.onmessage({ phase: 'download', percent });
          return new Promise(() => {});
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

async function openApp(t, color = false) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend, color);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  return { page, button };
}

async function openEditor(page, button) {
  await button('a.jpg').tap();
  const preview = page.getByAltText('a.jpg');
  await preview.evaluate((img) => img.decode());
  await button('Bild bearbeiten').tap();
  await page.waitForFunction(() => !!window.report);
  const editor = page.getByRole('dialog', { name: 'Bild bearbeiten' });
  const image = editor.locator('img').first();
  await image.evaluate((img) => img.decode());
  await editor.getByRole('navigation').waitFor();
  return { editor, image };
}

test('loading animation selection survives restart', async (t) => {
  const { page, button } = await openApp(t);
  for (const name of ['Fokus', 'Nur Fortschritt', 'Pixelinseln']) {
    await button('Menü').tap();
    await button('Einstellungen').tap();
    await page.getByRole('heading', { name: 'Ladeanimation' }).waitFor();
    if (name === 'Fokus') assert.equal(await button('Pixelinseln').getAttribute('aria-pressed'), 'true');
    await button(name).tap();
    await page.reload();
    await button('Menü').tap();
    await button('Einstellungen').tap();
    assert.equal(await button(name).getAttribute('aria-pressed'), 'true');
    await button('Zurück').tap();
    const { editor, image } = await openEditor(page, button);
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
        assert.ok(Math.abs(blur - ((11 * bounds.width) / 960) * (1 - percent / 100)) < 0.01);
        previousBlur = blur;
      } else {
        assert.equal(filter, 'none');
      }
    }
    if (name === 'Fokus') {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.waitForFunction((img) => getComputedStyle(img).filter === 'none', await image.elementHandle());
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    }
    await page.evaluate(() => window.report(100));
    await editor.getByRole('status').filter({ hasNotText: '%' }).waitFor();
    assert.equal(await image.evaluate((img) => getComputedStyle(img).filter), 'none');
    await page.reload();
  }
});

// Compare pixels with the sharp preview captured before the first download event.
async function redChannel(page, image) {
  const png = await image.screenshot({ style: '[role=status] { visibility: hidden }' });
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return Array.from(ctx.getImageData(0, 0, img.width, img.height).data.filter((_, i) => i % 4 === 0));
  }, png.toString('base64'));
}

for (const color of [true, false]) {
  test(`pixel islands reveal the downloaded share of a ${color ? 'color' : 'monochrome'} photo`, async (t) => {
    const { page, button } = await openApp(t, color);
    const { editor, image } = await openEditor(page, button);
    const sharp = await redChannel(page, image);
    let previous = [];
    for (const percent of [20, 75, 100]) {
      await page.evaluate((p) => window.report(p), percent);
      const status = editor.getByRole('status');
      await (
        percent === 100 ? status.filter({ hasNotText: '%' }) : status.filter({ hasText: percent + ' %' })
      ).waitFor();
      const pixels = await redChannel(page, image);
      const matches = pixels.map((pixel, i) => pixel === sharp[i]);
      const share = matches.filter(Boolean).length / matches.length;
      assert.ok(Math.abs(share - percent / 100) < 0.03, `expected ${percent}%, saw ${share * 100}%`);
      assert.ok(previous.every((revealed, i) => !revealed || matches[i]));
      if (percent === 100) assert.equal(share, 1);
      previous = matches;
    }
  });
}

test('unknown size stays static and reduced motion restores the preview until cancellation', async (t) => {
  const { page, button } = await openApp(t);
  const { editor, image } = await openEditor(page, button);
  const sharp = await redChannel(page, image);
  await page.evaluate(() => window.report(null));
  const unknown = await redChannel(page, image);
  assert.doesNotMatch(await editor.getByRole('status').innerText(), /%/);
  assert.ok(unknown.some((v, i) => v !== sharp[i]));
  assert.deepEqual(await redChannel(page, image), unknown);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => window.report(50));
  await editor.getByRole('status').filter({ hasText: '50 %' }).waitFor();
  const reduced = await redChannel(page, image);
  assert.ok(reduced.every((v, i) => v === sharp[i]));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await button('Abbrechen').tap();
  await page.evaluate(() => window.report(75));
  await editor.waitFor({ state: 'hidden' });
  await button('Bild bearbeiten').waitFor();
});
