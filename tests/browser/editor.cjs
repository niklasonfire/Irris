// With Vite running and Playwright + Chromium installed, run node --test tests/browser/editor.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

// Only replace Android IPC. The real gallery, editor, tools and gesture handlers run in the browser.
function installBackend({ width, height, aiProvider }) {
  const callbacks = new Map();
  const events = new Map();
  const image = document.createElement('canvas');
  image.width = width;
  image.height = height;
  const ctx = image.getContext('2d');
  ctx.fillStyle = 'silver';
  ctx.fillRect(0,0,width,height);
  const preview = image.toDataURL('image/jpeg');
  let callback = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback(handler) { callbacks.set(++callback,handler); return callback; },
    unregisterCallback() {},
    convertFileSrc: (s) => s === '/preview' ? preview : s,
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return null;
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'mobile_gallery_checksums':
          return Object.fromEntries(args.paths.map((path) => [path, path]));
        case 'list_images_recursive':
          return [{ path: '/photos/sample.NEF', modified: 1760000000 }];
        case 'load_settings':
          return { language: 'en', aiProvider };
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
        case 'calculate_auto_adjustments':
          return { exposure: 1, vibrance: 20 };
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
        case 'update_thumbnail_queue':
          for (const path of args.paths) events.get('thumbnail-generated')?.({payload:{path,thumbnailPath:'/preview',previewPath:'/preview'}});
          return;
        case 'plugin:event|listen':
          events.set(args.event,callbacks.get(args.handler));
          return args.handler;
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

async function openGallery(t, viewport, photo, scale, bottom = 0) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, hasTouch: true, isMobile: true });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom } });
  page.setDefaultTimeout(10000);
  await page.addInitScript(installBackend, photo);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('sample.NEF').waitFor();
  await page.evaluate((scale) => {
    document.documentElement.style.fontSize = scale * 100 + '%';
  }, scale);
  return { page, button };
}

for (const [width, height, bottom, scale] of [
  [320, 640, 24, 1.25],
  [360, 780, 0, 1],
  [424, 820, 48, 1],
]) {
  test(`bottom navigation stays anchored through editing at ${width}×${height} with ${bottom}px inset`, async (t) => {
    const { page, button } = await openGallery(t, { width, height }, { width: 450, height: 300 }, scale, bottom);
    const navigation = page.getByRole('navigation');
    const galleryNavBox = await navigation.boundingBox();
    assert.equal(galleryNavBox.y + galleryNavBox.height, height - bottom);
    await button('sample.NEF').click();
    const edit = button('Edit Image');
    const centerY = (box) => box.y + box.height / 2;
    const middle = centerY(galleryNavBox);
    assert.equal(centerY(await edit.boundingBox()), middle);
    await edit.click();
    await page.getByRole('button', { name: 'Export', disabled:false }).waitFor();
    assert.deepEqual(await navigation.filter({ has: button('Tools') }).boundingBox(), galleryNavBox);
    await button('Tools').click();
    await button('Exposure').click();
    assert.equal(centerY(await button('Confirm').boundingBox()), middle);
    await button('Cancel').click();
    await button('Close').click();
    assert.equal(centerY(await edit.boundingBox()), middle);
    await button('Close').click();
    await button('sample.NEF').waitFor();
    assert.deepEqual(await navigation.boundingBox(), galleryNavBox);
  });
}

async function openTools(t, viewport, photo, scale) {
  const { page, button } = await openGallery(t, viewport, photo, scale);
  await button('sample.NEF').click();
  await button('Edit Image').click();
  await button('Tools').click();
  return { page, button };
}

async function openLight(t, viewport, photo, scale) {
  const { page, button } = await openTools(t, viewport, photo, scale);
  await button('Exposure').click();
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  const slider = editor.getByRole('slider');
  await slider.waitFor();
  // Opening Light replaces the image source. Decode the tool preview once it is ready.
  const ready = () => editor.getByRole('button', { name: 'Confirm', exact: true, disabled: false }).waitFor();
  await ready();
  const image = editor.locator('img').first();
  await image.evaluate((img) => img.decode());
  return { page, button, editor, slider, image, ready };
}

test('Light keeps the photo centred when opening options, comparing and cancelling', async (t) => {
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
  await settle();
  assert.deepEqual(await image.boundingBox(), photo);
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
  assert.equal(normal.y, photo.y);
  assert.ok(normal.y + normal.height <= nav.y - 12);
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
  const dock = await page.locator('.editor-controls').boundingBox();
  assert.ok(Math.abs(photo.y - header.y - header.height - (dock.y - photo.y - photo.height)) < 0.5);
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

test('all tool icons fit the responsive grid and switching tools keeps the photo in place at large text', async (t) => {
  const { page, button } = await openTools(t, { width: 320, height: 640 }, { width: 450, height: 300 }, 1.5);
  const grid = page.getByRole('dialog', { name: 'Tools' }).getByRole('button').filter({ hasText: /./ });
  for (const [width, height, columns] of [
    [320, 640, 3],
    [640, 320, 2],
    [1024, 760, 7],
  ]) {
    await page.setViewportSize({ width, height });
    await grid.first().waitFor();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const photo = page.locator('.editor-area img').first();
    const position = await photo.boundingBox();
    if (width === 640) {
      const picker = await page.getByRole('dialog', { name: 'Tools' }).boundingBox();
      assert.ok(picker.x >= position.x + position.width - 0.5, 'landscape tools leave the entire photo visible');
    }
    const tools = await grid.evaluateAll((buttons) =>
      buttons.map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        const icon = button.querySelector('svg').getBoundingClientRect();
        return {
          name: button.textContent,
          x,
          y,
          width,
          height,
          offset: icon.y - y,
          overflow: button.scrollWidth > button.clientWidth || button.scrollHeight > button.clientHeight,
        };
      }),
    );
    assert.ok(tools.length >= 31);
    assert.ok(tools.some((tool) => tool.name === 'Crop & Transform'));
    for (const [i, tool] of tools.entries()) {
      assert.equal(tool.x, tools[i % columns].x, tool.name);
      assert.equal(tool.y, tools[i - (i % columns)].y, tool.name);
      assert.equal(tool.offset, tools[0].offset, tool.name);
      assert.ok(
        !tool.overflow && tool.x >= 0 && tool.x + tool.width <= width && tool.width >= 48 && tool.height >= 48,
        tool.name,
      );
      await button(tool.name).click();
      const title = tool.name === 'Exposure' ? 'Light' : tool.name;
      await page.getByRole('heading', { name: title, exact: true }).waitFor();
      assert.deepEqual(await photo.boundingBox(), position, tool.name + ' at ' + width);
      await button('Cancel').click();
      await button('Tools').click();
    }
  }
});

test('Exposure and Black & White keep modes distinct from switches through cancel and confirm', async (t) => {
  const { page, button } = await openTools(t, { width: 320, height: 640 }, { width: 450, height: 300 }, 1.25);
  const toggle = (name) => page.getByRole('switch', { name, exact: true });
  async function checkOptionsFit() {
    const clipped = await page
      .locator('button[aria-pressed]:visible, button[role=switch]:visible')
      .evaluateAll((buttons) =>
        buttons
          .filter((button) => {
            const { left, right } = button.getBoundingClientRect();
            return left < 0 || right > innerWidth || button.scrollWidth > button.clientWidth;
          })
          .map((button) => button.textContent),
      );
    assert.deepEqual(clipped, []);
  }
  async function reopen(tool, action) {
    await button(action).click();
    await button('Tools').click();
    await button(tool).click();
    if ((await button('Options').isVisible()) && (await button('Options').getAttribute('aria-expanded')) === 'false')
      await button('Options').click();
  }
  await button('Exposure').click();
  await button('Options').click();
  const modes = page.getByRole('group', { name: 'Tone Mapper' });
  const selected = () => modes.getByRole('button', { pressed: true }).innerText();
  const initial = await selected();
  const other = initial === 'Basic' ? 'AgX' : 'Basic';
  const camera = toggle('Match Camera'),
    baseline = toggle('Baseline Exposure');
  const switches = () => Promise.all([camera.isChecked(), baseline.isChecked()]);
  const before = await switches();
  await checkOptionsFit();
  await button(other).click();
  await camera.click();
  await baseline.click();
  assert.equal(await selected(), other);
  assert.deepEqual(
    await switches(),
    before.map((v) => !v),
  );
  await reopen('Exposure', 'Cancel');
  assert.equal(await selected(), initial);
  assert.deepEqual(await switches(), before);
  await camera.click();
  await button(other).click();
  await reopen('Exposure', 'Confirm');
  assert.equal(await selected(), other);
  assert.deepEqual(await switches(), [!before[0], before[1]]);
  const bw = 'Black & White';
  await reopen(bw, 'Cancel');
  await toggle(bw).click();
  await checkOptionsFit();
  await button('Red').click();
  await button('Highlights').click();
  await button('Filter').click();
  assert.equal(await button('Red').getAttribute('aria-pressed'), 'true');
  await reopen(bw, 'Cancel');
  assert.equal(await toggle(bw).isChecked(), false);
  await toggle(bw).click();
  await page.setViewportSize({ width: 533, height: 320 });
  const film = page.getByRole('combobox');
  assert.ok((await film.boundingBox()).width >= 48, 'film picker remains tappable beside the photo');
  await button('Blue').click();
  await reopen(bw, 'Confirm');
  assert.equal(await toggle(bw).isChecked(), true);
  assert.equal(await button('Blue').getAttribute('aria-pressed'), 'true');
});

test('double-tapping the ruler preserves Grain Size, whose default is not zero', async (t) => {
  const { page, button } = await openTools(t, { width: 360, height: 640 }, { width: 450, height: 300 }, 1);
  await button('Grain').click();
  await button('Amount').click();
  await page.getByRole('button', { name: /^Size/ }).click();
  const slider = page.getByRole('slider', { name: 'Size' });
  assert.equal(await slider.getAttribute('aria-valuenow'), '25');
  await slider.dblclick();
  assert.equal(await slider.getAttribute('aria-valuenow'), '25');
  assert.equal(await button('Reset').count(), 0);
});

test('Straighten keeps Apply off the photo and hides its line during original comparison', async (t) => {
  const { page, button } = await openTools(t, { width: 360, height: 640 }, { width: 300, height: 600 }, 1);
  await button('Straighten Tool').click();
  const apply = button('Apply');
  await apply.waitFor();
  const image = page.getByRole('dialog', { name: 'Edit Image' }).locator('img').first();
  const photo = await image.boundingBox();
  assert.ok((await apply.boundingBox()).y >= photo.y + photo.height);
  const stage = image.locator('..');
  const line = stage.locator('svg:has(line)');
  const handles = stage.locator('.icon-button');
  await line.waitFor();
  assert.equal(await handles.count(), 2);
  await page.mouse.move(photo.x + photo.width / 2, photo.y + photo.height / 4);
  await page.mouse.down();
  await stage.locator('img').nth(1).waitFor();
  assert.equal(await line.count(), 0);
  assert.equal(await handles.count(), 0);
  assert.ok(await apply.isDisabled());
  await page.mouse.up();
  await line.waitFor();
  assert.equal(await handles.count(), 2);
  await apply.click();
});

async function visiblePart(locator) {
  return locator.evaluate(
    (el) =>
      new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          resolve({ fraction: entry.intersectionRatio, width: entry.intersectionRect.width });
        });
        observer.observe(el);
      }),
  );
}

test('the wheel and graph are fully visible without scrolling or covering the photo', async (t) => {
  const { page, button } = await openTools(t, { width: 640, height: 320 }, { width: 450, height: 300 }, 1.25);
  for (const [tool, selector] of [
    ['Color Grading', '.w-color-wheel'],
    ['Curves', 'svg[viewBox="0 0 255 255"]'],
  ]) {
    await button(tool).click();
    const control = page.locator(selector).first();
    for (const [width, height] of [
      [640, 320],
      [533, 320],
      [320, 480],
      [424, 820],
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok((await visiblePart(control)).fraction > 0.99, tool + ' at ' + width);
      const box = await control.boundingBox();
      assert.ok(box.width >= 120 && box.height >= 120, tool + ' at ' + width);
      const photo = await page.locator('.editor-area img').first().boundingBox();
      assert.ok(photo.y + photo.height <= box.y || photo.x + photo.width <= box.x);
      assert.ok(box.y + box.height <= (await button('Confirm').boundingBox()).y);
    }
    await button('Cancel').click();
    await button('Tools').click();
  }
});

async function swipe(page, x, y, dx, dy) {
  const session = await page.context().newCDPSession(page);
  for (let i = 0; i <= 8; i++) {
    await session.send('Input.dispatchTouchEvent', {
      type: i ? 'touchMove' : 'touchStart',
      touchPoints: [{ x: x + (dx * i) / 8, y: y + (dy * i) / 8 }],
    });
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await session.detach();
  // Chromium suppresses a tap immediately after a synthetic fling.
  await page.waitForTimeout(500);
}

test('editor gestures also start in the empty dock and beside the landscape preview', async (t) => {
  const { page, editor, slider, button } = await openLight(
    t,
    { width: 360, height: 720 },
    { width: 450, height: 300 },
    1,
  );
  const readout = await button('Exposure').boundingBox();
  await swipe(page, 180, readout.y - 12, 0, -88);
  assert.equal(await editor.getByRole('slider', { name: 'Highlights' }).count(), 1);
  await swipe(page, 180, readout.y - 12, 0, 88);
  assert.equal(await editor.getByRole('slider', { name: 'Exposure' }).count(), 1);
  // The unoccupied gap between the parameter name and its numeric value.
  await swipe(page, 210, readout.y + 24, 0, -88);
  assert.equal(await editor.getByRole('slider', { name: 'Highlights' }).count(), 1);
  await swipe(page, 36, 24, 0, 88);
  assert.equal(await editor.getByRole('slider', { name: 'Exposure' }).count(), 1);
  await page.setViewportSize({ width: 780, height: 360 });
  await swipe(page, 730, 165, -100, 0);
  assert.ok(Number(await slider.getAttribute('aria-valuenow')) < 0);
});

test('dragging the wheel and the curve changes only the instrument under the finger', async (t) => {
  const { page, button } = await openTools(t, { width: 360, height: 740 }, { width: 300, height: 450 }, 1);
  await button('Color Grading').tap();
  const hue = page.getByRole('slider', { name: 'Hue' });
  assert.equal(await hue.getAttribute('aria-valuenow'), '0');
  const wheel = await page.locator('.w-color-wheel').first().boundingBox();
  await swipe(page, wheel.x + wheel.width / 2, wheel.y + wheel.height / 2, 0, -48);
  assert.ok(Number(await hue.getAttribute('aria-valuenow')) > 0);
  await button('Shadows').tap();
  assert.equal(await hue.getAttribute('aria-valuenow'), '0');
  await button('Cancel').tap();
  await button('Tools').tap();
  await button('Curves').tap();
  const graph = page.locator('svg[viewBox="0 0 255 255"]');
  const points = graph.locator('circle');
  const box = await graph.boundingBox();
  await swipe(page, box.x + box.width / 2, box.y + box.height / 2, 10, -24);
  assert.equal(await points.count(), 3);
  assert.ok(Number(await points.nth(1).getAttribute('cy')) < 100);
  await page.getByRole('combobox').first().selectOption('parametric');
  assert.equal(await graph.locator('line').count(), 3);
  assert.equal(await points.count(), 0);
});

test('scrolling advanced options leaves the photo, ruler and actions in place on a short phone', async (t) => {
  const { page, button, image, slider, ready } = await openLight(
    t,
    { width: 320, height: 480 },
    { width: 300, height: 600 },
    1.25,
  );
  const original = await image.boundingBox();
  await button('Options').tap();
  const panel = page.locator('.editor-panel');
  await panel.waitFor();
  const box = await panel.boundingBox();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await ready();
  const photo = await image.boundingBox();
  assert.deepEqual(photo, original);
  const ruler = await slider.boundingBox();
  const confirm = await button('Confirm').boundingBox();
  assert.ok(photo.y + photo.height <= box.y);
  assert.ok(ruler.y >= box.y + box.height);
  await swipe(page, 160, box.y + box.height - 8, 0, -100);
  await page.waitForFunction(() => document.querySelector('.editor-panel').scrollTop > 0);
  assert.deepEqual(await image.boundingBox(), photo);
  assert.deepEqual(await slider.boundingBox(), ruler);
  assert.deepEqual(await button('Confirm').boundingBox(), confirm);
  await swipe(page, ruler.x + 40, ruler.y + 24, 80, 0);
  assert.equal(await slider.getAttribute('aria-valuenow'), '1');
  await button('Options').tap();
  await panel.waitFor({ state: 'hidden' });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await ready();
  assert.deepEqual(await image.boundingBox(), original);
});

test('tool search resets between visits and brush controls work with the drawer closed', async (t) => {
  const { page, button } = await openTools(t, { width: 360, height: 720 }, { width: 300, height: 450 }, 1);
  const preview = page.locator('.editor-area img').first();
  const bounds = await preview.boundingBox();
  const picker = page.getByRole('dialog', { name: 'Tools' });
  await picker.evaluate((node) => Promise.all(node.getAnimations().map((animation) => animation.finished)));
  assert.equal((await picker.boundingBox()).y, 288);
  assert.equal(await page.locator('.editor-studio + .sheet-backdrop img').count(), 0);
  const search = page.getByRole('searchbox');
  await search.fill('nothing matches');
  await page.getByText('No Results Found').waitFor();
  await search.fill(' MaSK ');
  assert.deepEqual(await toolNames(page), ['Masks']);
  await button('Masks').tap();
  assert.deepEqual(await preview.boundingBox(), bounds);
  await button('Brush').tap();
  const size = page.getByRole('slider', { name: 'Brush Size' });
  await size.waitFor();
  assert.deepEqual(await preview.boundingBox(), bounds);
  const brushBox = await size.boundingBox();
  await button('Options').tap();
  await page.locator('.editor-panel').waitFor({ state: 'hidden' });
  assert.deepEqual(await size.boundingBox(), brushBox);
  assert.deepEqual(await preview.boundingBox(), bounds);
  await size.press('ArrowRight');
  assert.equal(await size.inputValue(), '37');
  await page.getByRole('combobox', { name: 'Brush Size' }).selectOption({ label: 'Brush Feather' });
  await page.getByRole('slider', { name: 'Brush Feather' }).waitFor();
  const photo = await page.locator('.editor-area img').first().boundingBox();
  await swipe(page, photo.x + 40, photo.y + 48, 60, 60);
  await button('Undo').tap();
  await page.getByRole('button', { name: 'Undo', disabled: true }).waitFor();
  await button('Options').tap();
  await page.locator('.editor-panel').waitFor();
  assert.ok(await page.getByRole('slider', { name: 'Brush Feather' }).isVisible());
  await button('Cancel').tap();
  await button('Tools').tap();
  assert.equal(await search.inputValue(), '');
  assert.deepEqual(await toolNames(page), desktopTools);
});

test('Auto in Light limits its edits to basic corrections while global Auto can adjust color', async (t) => {
  const { page, button, slider } = await openLight(t, { width: 360, height: 640 }, { width: 450, height: 300 }, 1);
  await button('Auto Adjust').click();
  await page.getByText('+1.00 EV', { exact: true }).waitFor();
  await button('Undo').click();
  assert.equal(await slider.getAttribute('aria-valuenow'), '0');
  await button('Redo').click();
  await button('Confirm').click();
  await button('Tools').click();
  await button('Vibrance').click();
  assert.equal(await slider.getAttribute('aria-valuenow'), '0');
  await button('Cancel').click();
  await button('Tools').click();
  await button('Auto Adjust').click();
  await button('Confirm').click();
  await button('Tools').click();
  await button('Vibrance').click();
  assert.equal(await slider.getAttribute('aria-valuenow'), '20');
});

for (const viewport of [
  { width: 320, height: 480 },
  { width: 360, height: 780 },
  { width: 780, height: 360 },
]) {
  test(`Exposure and Color Grading keep the fitted photo and the panned zoom at ${viewport.width}×${viewport.height}`, async (t) => {
    const { page, button, image, ready } = await openLight(t, viewport, { width: 600, height: 800 }, 1);
    async function compareTools() {
      const expected = await image.boundingBox();
      for (const [action, tool] of [
        ['Confirm', 'Color Grading'],
        ['Cancel', 'Exposure'],
      ]) {
        await button(action).click();
        await button('Tools').click();
        assert.deepEqual(await image.boundingBox(), expected, 'tool picker');
        await button(tool).click();
        await ready();
        assert.deepEqual(await image.boundingBox(), expected, tool);
      }
    }
    await compareTools();
    const fit = await image.boundingBox();
    const session = await page.context().newCDPSession(page);
    const center = { x: fit.x + fit.width / 2, y: fit.y + fit.height / 2 };
    async function pinch(type, radius, shift = 0) {
      await session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: radius ? [-radius, radius].map((dx) => ({ x: center.x + dx, y: center.y + shift })) : [],
      });
    }
    await pinch('touchStart', 16);
    await pinch('touchMove', 48);
    await pinch('touchMove', 48, 24);
    await pinch('touchEnd');
    await ready();
    const zoom = await image.boundingBox();
    assert.ok(zoom.width > fit.width * 2);
    assert.ok(zoom.y + zoom.height / 2 > center.y + 16);
    await compareTools();
    if (viewport.width > viewport.height) {
      assert.ok((await visiblePart(image)).width > 300, 'zoom can use the space opposite the tool panel');
    }
    if (viewport.height <= 500) {
      await button('Cancel').click();
      await button('Toggle Analytics Display').click();
      await button('Tools').click();
      await button('Exposure').click();
      await ready();
      assert.deepEqual(await image.boundingBox(), zoom);
    }
  });
}

test('the landscape side panel leaves exposure swipe sensitivity unchanged', async (t) => {
  const { page, slider } = await openLight(t, { width: 780, height: 360 }, { width: 600, height: 400 }, 1);
  const ruler = await slider.boundingBox();
  await page.mouse.move(ruler.x + 48, ruler.y + 24);
  await page.mouse.down();
  await page.mouse.move(ruler.x + 243, ruler.y + 24);
  await page.mouse.up();
  assert.equal(await slider.getAttribute('aria-valuenow'), '1');
});

const desktopTools = [
  'Auto Adjust',
  'Exposure',
  'Curves',
  'White Balance',
  'Vibrance',
  'Black & White',
  'Color Grading',
  'Color Mixer',
  'Color Calibration',
  'Sharpening',
  'Presence',
  'Noise Reduction',
  'Enhance',
  'Chromatic Aberration',
  'Negative Conversion',
  'Creative',
  'Lens Blur',
  'Relight',
  'Fog',
  'LUT',
  'Vignette',
  'Motion Blur',
  'Pixelate',
  'Grain',
  'Crop & Transform',
  'Straighten Tool',
  'Guided Perspective',
  'Transform',
  'Lens Correction',
  'Masks',
  'Retouch',
];

async function reloadTools(page, button) {
  await page.reload();
  await button('sample.NEF').click();
  await button('Edit Image').click();
  await button('Tools').click();
  await button('Tool order').waitFor();
}

async function toolNames(page) {
  const grid = page.getByRole('dialog', { name: 'Tools' }).getByRole('button').filter({ hasText: /./ });
  await grid.first().waitFor();
  return grid.allTextContents();
}

test('tool order follows the RapidRAW desktop panels by default', async (t) => {
  const { page } = await openTools(t, { width: 360, height: 780 }, { width: 450, height: 300 }, 1);
  assert.deepEqual(await toolNames(page), desktopTools);
});

test('thematic tool order groups every tool once and keeps corrections together after reload', async (t) => {
  const { page, button } = await openTools(t, { width: 320, height: 640 }, { width: 450, height: 300 }, 1.5);
  await button('Tool order').click();
  await button('Thematic').click();
  await button('Confirm').click();
  await button('Tool order').waitFor();
  await reloadTools(page, button);
  assert.deepEqual(await page.getByRole('heading', { level: 3 }).allTextContents(), [
    'Light',
    'Color',
    'Corrections',
    'Details',
    'Effects',
  ]);
  assert.deepEqual((await toolNames(page)).sort(), [...desktopTools].sort());
  const corrections = page.getByRole('region', { name: 'Corrections' });
  assert.equal(await corrections.getByRole('button', { name: 'Crop & Transform' }).count(), 1);
  await corrections.getByRole('button', { name: 'Lens Correction' }).click();
  await page.getByRole('heading', { name: 'Lens Correction' }).waitFor();
});

test('custom tool order survives touch drag, reload and mode switches', async (t) => {
  const { page, button } = await openTools(t, { width: 360, height: 780 }, { width: 450, height: 300 }, 1);
  await button('Tool order').click();
  await button('Custom').click();
  const rows = page.getByRole('listitem');
  const first = await rows.first().boundingBox();
  const third = await rows.nth(2).boundingBox();
  const session = await page.context().newCDPSession(page);
  const x = first.x + 24;
  const y = first.y + first.height / 2;
  for (let i = 0; i <= 8; i++) {
    await session.send('Input.dispatchTouchEvent', {
      type: i ? 'touchMove' : 'touchStart',
      touchPoints: [{ x, y: y + ((third.y - first.y) * i) / 8 }],
    });
  }
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await button('Confirm').click();
  const expected = ['Exposure', 'Curves', 'Auto Adjust', ...desktopTools.slice(3)];
  assert.deepEqual(await toolNames(page), expected);
  await reloadTools(page, button);
  assert.deepEqual(await toolNames(page), expected);
  for (const mode of ['RapidRAW', 'Custom']) {
    await button('Tool order').click();
    await button(mode).click();
    await button('Confirm').click();
    assert.deepEqual(await toolNames(page), mode === 'Custom' ? expected : desktopTools);
  }
  await button('Close').click();
  assert.deepEqual(await page.locator('.editor-shortcuts button').allTextContents(), expected.slice(0, 4));
  await button('Exposure').tap();
  await page.getByRole('slider', { name: 'Exposure' }).waitFor();
});

test('tool order supports keyboard moves and resets only on confirmation', async (t) => {
  const { page, button } = await openTools(t, { width: 320, height: 640 }, { width: 450, height: 300 }, 1.5);
  await button('Tool order').click();
  await button('Custom').click();
  const up = button('Move up Exposure');
  assert.equal(await up.count(), 1);
  await up.press('Enter');
  await button('Confirm').click();
  const moved = ['Exposure', 'Auto Adjust', ...desktopTools.slice(2)];
  assert.deepEqual(await toolNames(page), moved);
  for (const action of ['Close', 'Confirm']) {
    await button('Tool order').click();
    await button('Reset to Default').click();
    await page.getByRole('dialog', { name: 'Tool order' }).getByRole('button', { name: action }).click();
    assert.deepEqual(await toolNames(page), action === 'Close' ? moved : desktopTools);
  }
  await button('Tool order').click();
  await button('Custom').click();
  await button('Confirm').click();
  assert.deepEqual(await toolNames(page), desktopTools);
});

test('tool order shows only available tools in all modes with AI disabled', async (t) => {
  const { page, button } = await openTools(
    t,
    { width: 320, height: 640 },
    { width: 450, height: 300, aiProvider: 'ai-free' },
    1.5,
  );
  const hidden = ['Enhance', 'Lens Blur', 'Relight', 'Fog'];
  const available = desktopTools.filter((name) => !hidden.includes(name));
  assert.deepEqual(await toolNames(page), available);
  await button('Tool order').click();
  await button('Thematic').click();
  await button('Confirm').click();
  assert.deepEqual((await toolNames(page)).sort(), [...available].sort());
  await button('Tool order').click();
  await button('Custom').click();
  assert.equal(await page.getByRole('listitem').count(), available.length);
  await button('Move down Noise Reduction').click();
  await button('Confirm').click();
  const names = await toolNames(page);
  assert.deepEqual(names.slice(11, 13), ['Chromatic Aberration', 'Noise Reduction']);
  assert.deepEqual(names.sort(), [...available].sort());
});

test('tool order retries a temporary storage failure without replacing the custom list', async (t) => {
  const { page, button } = await openTools(t, { width: 360, height: 780 }, { width: 450, height: 300 }, 1);
  await button('Tool order').click();
  await button('Custom').click();
  await button('Move up Exposure').click();
  await button('Confirm').click();
  const expected = ['Exposure', 'Auto Adjust', ...desktopTools.slice(2)];
  assert.deepEqual(await toolNames(page), expected);
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function () {
      IDBFactory.prototype.open = open;
      throw new DOMException('Storage temporarily unavailable', 'UnknownError');
    };
  });
  await reloadTools(page, button);
  assert.deepEqual(await toolNames(page), expected);
});

test('unreadable tool order keeps all tools accessible without offering to overwrite preferences', async (t) => {
  const { page, button } = await openGallery(t, { width: 360, height: 780 }, { width: 450, height: 300 }, 1);
  await page.evaluate(() => {
    IDBFactory.prototype.open = function () {
      throw new DOMException('Storage unavailable', 'UnknownError');
    };
  });
  await button('sample.NEF').click();
  await button('Edit Image').click();
  await button('Tools').click();
  assert.deepEqual(await toolNames(page), desktopTools);
  assert.equal(await button('Tool order').count(), 0);
  await page.getByRole('alert').filter({ hasText: 'Tool order' }).waitFor();
  await button('Exposure').click();
  await page.getByRole('heading', { name: 'Light' }).waitFor();
});

test('photo title and back target stay aligned from viewer to editor', async (t) => {
  const { page, button } = await openGallery(t, { width: 360, height: 780 }, { width: 450, height: 300 }, 1);
  await button('sample.NEF').click();
  const title = (dialog) =>
    dialog.getByText('sample.NEF', { exact: true }).evaluate((text) => {
      const { x, y } = text.getBoundingClientRect();
      return { x, y, font: getComputedStyle(text).fontSize };
    });
  const viewer = page.getByRole('dialog', { name: 'sample.NEF' });
  const before = await title(viewer);
  const close = await viewer.getByRole('button', { name: 'Close' }).boundingBox();
  await button('Edit Image').click();
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  await editor.getByRole('button', { name:'Export',disabled:false }).waitFor();
  assert.deepEqual(await title(editor), before);
  assert.deepEqual(await editor.getByRole('button', { name: 'Close' }).boundingBox(), close);
});

async function galleryWithSystemNavigation(t) {
  const viewport = { width: 360, height: 780 };
  const bottom = 48;
  const gallery = await openGallery(t, viewport, { width: 450, height: 300 }, 1, bottom);
  return { ...gallery, navigationTop: viewport.height - bottom };
}

test('Metadata indicates expansion and keeps details above system navigation', async (t) => {
  const { page, button, navigationTop } = await galleryWithSystemNavigation(t);
  await button('sample.NEF').click();
  const info = button('Metadata');
  const readBackgroundColor = () => info.evaluate((el) => getComputedStyle(el).backgroundColor);
  const closed = await readBackgroundColor();
  await info.click();
  const details = await page.getByRole('definition').last().boundingBox();
  assert.ok(details.y + details.height <= navigationTop);
  assert.notEqual(await readBackgroundColor(), closed);
  await page.evaluate(() => window.__handleAndroidBack());
  await page.getByRole('definition').last().waitFor({ state: 'hidden' });
  assert.equal(await readBackgroundColor(), closed);
});

test('More keeps local metadata and sidecar export on the displayed library file', async (t) => {
  const { page, button } = await galleryWithSystemNavigation(t);
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'mobile_export_pair') return invoke(command, args);
      window.exportedPath = args.path;
      return true;
    };
  });
  await button('sample.NEF').click();
  await button('More').click();
  const menu = page.getByRole('dialog', { name: 'More', exact: true });
  await menu.getByRole('button', { name: 'Metadata' }).click();
  await page.getByRole('definition').filter({ hasText: 'sample.NEF' }).waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('More').click();
  await button('Export photo and .rrdata').click();
  await page.getByRole('button', { name: 'Edit Image', disabled: false }).waitFor();
  assert.equal(await page.evaluate(() => window.exportedPath), '/photos/sample.NEF');
});

async function openMerge(t) {
  const { page, button, navigationTop } = await galleryWithSystemNavigation(t);
  await button('sample.NEF').press('Shift+Space');
  await button('More').click();
  return { page, button, navigationTop };
}

test('Merge keeps Cancel clear of Android navigation and disabled choices readable', async (t) => {
  const { page, navigationTop } = await openMerge(t);
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Merge' });
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  const bounds = await cancel.boundingBox();
  assert.ok(bounds.y + bounds.height <= navigationTop);
  const hdr = dialog.getByRole('button', { name: 'Merge to HDR' });
  assert.equal(await hdr.isDisabled(), true);
  assert.equal(await hdr.evaluate((el) => getComputedStyle(el).opacity), '1');
  await cancel.click();
  await dialog.waitFor({ state: 'hidden' });
});

test('Frame Editor keeps its error footer above Android navigation', async (t) => {
  const { page, button, navigationTop } = await openMerge(t);
  await page.evaluate(() => (window.__TAURI_OS_PLUGIN_INTERNALS__ = { platform: 'android' }));
  await button('Frame Editor').click();
  const close = button('Close');
  await close.waitFor();
  await close.hover();
  const bounds = await close.boundingBox();
  assert.ok(bounds.y + bounds.height <= navigationTop);
});

test('Edit Image gives press feedback in the viewer bar', async (t) => {
  const { page, button } = await galleryWithSystemNavigation(t);
  await button('sample.NEF').click();
  const edit = button('Edit Image');
  const color = () => edit.evaluate((el) => getComputedStyle(el).backgroundColor);
  await edit.hover();
  const idle = await color();
  await page.mouse.down();
  assert.notEqual(await color(), idle);
});

test('Open photo cancels, edits a single JPEG without importing and reopens its saved edit', async (t) => {
  const { page, button } = await openGallery(t, { width: 320, height: 640 }, { width: 450, height: 300 }, 1.25, 48);
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    let cancelled = false;
    const external = { path: '/external-edits/key/test.jpg', token: 'one', linked: false };
    window.operations = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      window.operations.push(command);
      if (command === 'mobile_open_document') {
        if (!cancelled) {
          cancelled = true;
          return null;
        }
        return external;
      }
      if (command === 'load_image') return { ...(await invoke(command, args)), is_raw: false };
      if (command === 'save_metadata_and_update_thumbnail')
        localStorage.setItem(args.path, JSON.stringify(args.adjustments));
      if (command === 'load_metadata') return { adjustments: JSON.parse(localStorage.getItem(args.path)) };
      return invoke(command, args);
    };
  });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await button('Menu').tap();
  await button('Open photo').tap();
  await button('Choose file').tap();
  await page.getByRole('heading', { name: 'Open photo' }).waitFor();
  await button('Choose file').tap();
  await button('Tools').tap();
  await button('Exposure').tap();
  await page.getByText('0.00 EV', { exact: true }).click();
  await page.getByRole('textbox').fill('0.35');
  await page.getByRole('textbox').press('Enter');
  await button('Confirm').tap();
  await button('Tools').waitFor();
  await back();
  await button('Choose file').tap();
  await button('Tools').tap();
  await button('Exposure').tap();
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuenow'), '0.35');
  await back();
  await back();
  await back();
  await button('sample.NEF').waitFor();
  assert.equal(await button('test.jpg').count(), 0);
  const calls = await page.evaluate(() => window.operations);
  assert.equal(calls.filter((cmd) => cmd === 'mobile_close_document').length, 2);
  assert.equal(calls.includes('mobile_import_document'), false);
  assert.equal(
    calls.some((cmd) => cmd.startsWith('mobile_immich_upload')),
    false,
  );
});

test('Open photo from folder offers RAW edits, handles a changed sidecar and keeps both exports available', async (t) => {
  const { page, button } = await openGallery(t, { width: 360, height: 780 }, { width: 450, height: 300 }, 1, 24);
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.exports = [];
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === 'mobile_pick_edit_folder')
        return [
          { name: 'night.NEF', path: 'source:night', sidecar: true },
          { name: 'day.ARW', path: 'source:day', sidecar: false },
        ];
      if (command === 'mobile_open_document') {
        return { path: '/external-edits/key/' + args.name, token: args.name, linked: args.name === 'night.NEF' };
      }
      if (command === 'load_metadata' && args.path.endsWith('night.NEF')) return { adjustments: { exposure: 0.7 } };
      if (command === 'mobile_document_status' && args.persist) throw new Error('Changed .rrdata');
      if (command === 'mobile_export_pair' || command === 'mobile_output') {
        window.exports.push([command, args.path]);
        return true;
      }
      return invoke(command, args);
    };
  });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await button('Menu').tap();
  await button('Open photo').tap();
  const folder = button('Open photo from folder');
  await folder.tap();
  await page.getByText('night.NEF.rrdata', { exact: true }).waitFor();
  await back();
  await folder.tap();
  await page.getByRole('button', { name: /night.NEF/ }).tap();
  await button('Tools').tap();
  await button('Exposure').tap();
  const slider = page.getByRole('slider');
  assert.equal(await slider.getAttribute('aria-valuenow'), '0.7');
  await slider.dblclick();
  await button('Confirm').tap();
  await page.getByText(/\.rrdata file changed/).waitFor();
  await button('Export').tap();
  await button('Export photo and .rrdata').tap();
  await button('Export').tap();
  await button('Export locally').tap();
  assert.deepEqual(await page.evaluate(() => window.exports), [
    ['mobile_export_pair', '/external-edits/key/night.NEF'],
    ['mobile_output', '/external-edits/key/night.NEF'],
  ]);
  await back();
  await folder.tap();
  await button('day.ARW').tap();
  await page.getByText('Edits are saved only in Irris on this device.').waitFor();
  await button('Tools').waitFor();
  await back();
  await back();
  await button('sample.NEF').waitFor();
});
