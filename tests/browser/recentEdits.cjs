// With Vite running and Playwright + Chromium installed, run node --test tests/browser/recentEdits.cjs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { longPress } = require('./selectionGesture.cjs');

function backend() {
  let callback = 0;
  const photo = {
    id: 'cloud',
    version: '1',
    width: 120,
    height: 80,
    originalFileName: 'cloud.jpg',
    fileCreatedAt: '2021-01-01',
  };
  const rendered = {
    cover: { ...photo, id: 'rendered', originalFileName: 'rendered.jpg' },
    members: ['cloud', 'rendered'],
  };
  const canvas = document.createElement('canvas');
  canvas.width = 120;
  canvas.height = 80;
  const context = canvas.getContext('2d');
  const handlers = new Map();
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback(fn) {
      handlers.set(++callback, fn);
      return callback;
    },
    unregisterCallback(id) {
      handlers.delete(id);
    },
    convertFileSrc() {
      return canvas.toDataURL();
    },
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return localStorage.scope ? { serverUrl: 'https://immich.example.org' } : null;
        case 'mobile_immich_connect':
          return { scope: localStorage.scope, offline: !!localStorage.offline, items: [photo], more: false };
        case 'mobile_immich_page':
          return { items: [], more: false };
        case 'mobile_immich_open':
          return { path: '/immich/cloud.jpg', assetId: photo.id, offline: !!localStorage.offline };
        case 'mobile_immich_sync':
          if (localStorage.offline) throw 'offline';
          return;
        case 'mobile_immich_import':
          localStorage.rendered = 'yes';
          return rendered;
        case 'mobile_immich_save':
          if (localStorage.rendered)
            return {
              cover: { ...photo, id: 'later', originalFileName: 'later.jpg' },
              members: [...rendered.members, 'later'],
            };
          if (localStorage.offline) {
            localStorage.queued = 'yes';
            return {queued:'job-a'};
          }
          return rendered;
        case 'mobile_immich_resume':
          if (args.publish && localStorage.queued) {
            delete localStorage.queued;
            localStorage.rendered = 'yes';
            return { outputs: [{...rendered,jobId:'job-a'}], pending: 0 };
          }
          return { outputs: [], pending: Number(!!localStorage.queued) };
        case 'mobile_immich_stacks':
          return localStorage.scope === 'home' && localStorage.rendered ? [rendered] : [];
        case 'load_settings':
          return { language: 'en' };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'list_images_recursive':
          if (localStorage.removed) return [];
          return ['local.jpg', 'other.jpg'].map((name, i) => ({ path: '/photos/' + name, modified: 1700001000 + i }));
        case 'mobile_gallery_checksums':
          return Object.fromEntries(args.paths.map((path) => [path, path]));
        case 'plugin:event|listen':
          if (args.event === 'thumbnails-cached') window.thumbs = handlers.get(args.handler);
          return args.handler;
        case 'update_thumbnail_queue':
          window.thumbs?.({ payload: args.paths.map((path) => ({ path, previewPath: path, thumbnailPath: path })) });
          return;
        case 'mobile_open_document': {
          const path = '/data/external-edits/checksum/card.NEF';
          if (args.path && (args.path !== path || window.denied)) throw 'permission';
          return { path, token: 'working', linked: true, conflict: false };
        }
        case 'mobile_document_status':
          return true;
        case 'load_metadata':
          return { adjustments: JSON.parse(localStorage.getItem(args.path) ?? 'null') };
        case 'load_image':
          return { width: 120, height: 80, is_raw: false };
        case 'calculate_auto_adjustments':
          return { exposure: window.exposure ?? 1 };
        case 'save_metadata_and_update_thumbnail':
          if (window.delaySave)
            await new Promise((resolve) => {
              window.finishSave = resolve;
            });
          if (window.saveFailed) throw 'storage';
          localStorage.setItem(args.path, JSON.stringify(args.adjustments));
          return;
        case 'generate_preview_for_path':
          window.unadjustedPreview = [args.path, args.jsAdjustments];
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
        case 'mobile_immich_thumbnail':
        case 'apply_adjustments':
          context.fillStyle = 'steelblue';
          context.fillRect(0, 0, canvas.width, canvas.height);
          return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
        default:
          return [];
      }
    },
  };
}

async function start(t, bottom = 24) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(backend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.evaluate(() => (document.documentElement.style.fontSize = '125%'));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  async function edit(name, action = 'Confirm', publish = false) {
    await button(name).tap();
    await button('Edit Image').tap();
    const editor = page.getByRole('dialog', { name: 'Edit Image' });
    await editor.getByRole('button', { name: 'Export', disabled: false }).waitFor();
    await button('Tools').tap();
    await button('Auto Adjust').tap();
    await editor.getByRole('button', { name: 'Confirm', disabled: false }).waitFor();
    await button(action).tap();
    await editor.getByRole('button', { name: 'Export', disabled: false }).waitFor();
    if (publish) {
      await button('Export').tap();
      await button('Save').tap();
    } else await back();
    await editor.waitFor({ state: 'hidden' });
    await back();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
  }
  async function recent(count) {
    await button('Library').tap();
    await button('Recently edited').waitFor();
    await page
      .getByRole('button', { name: 'Recently edited' })
      .and(page.locator('[aria-description="' + count + '"]'))
      .waitFor();
    await button('Recently edited').tap();
    await page.getByRole('heading', { name: 'Recently edited' }).waitFor();
  }
  return { page, button, back, edit, recent };
}

test('recent local edits survive restart, ignore discarded edits and move on a new save', async (t) => {
  const { page, button, back, edit, recent } = await start(t);
  await edit('local.jpg');
  await edit('other.jpg', 'Cancel');
  await recent(1);
  await button('local.jpg').waitFor();
  assert.equal(await button('other.jpg').count(), 0);
  await back();
  await button('Photos').tap();
  await edit('other.jpg');
  await page.reload();
  await recent(2);
  const names = () =>
    page
      .locator('[data-key]:visible button[aria-label]')
      .evaluateAll((buttons) => buttons.map((button) => button.ariaLabel));
  await button('local.jpg').waitFor();
  assert.deepEqual(await names(), ['other.jpg', 'local.jpg']);
  await page.evaluate(() => (window.exposure = 2));
  await edit('local.jpg');
  assert.deepEqual(await names(), ['local.jpg', 'other.jpg']);
  await longPress(page, button('local.jpg'));
  await button('More').waitFor();
  await back();
  await page.getByRole('heading', { name: 'Recently edited' }).waitFor();
  await back();
  await button('Recently edited').waitFor();
});

test('an offline Immich save resolves to its exact version without moving above a newer local edit', async (t) => {
  const { page, button, back, edit, recent } = await start(t, 48);
  await page.evaluate(() => {
    localStorage.scope = 'home';
    localStorage.offline = 'yes';
  });
  await page.reload();
  await edit('cloud.jpg', 'Cancel');
  await recent(0);
  await page.getByText('No photos', { exact: true }).waitFor();
  await button('Photos').tap();
  await edit('cloud.jpg', 'Confirm', true);
  await edit('local.jpg');
  await recent(2);
  await button('cloud.jpg').waitFor();
  await page.evaluate(() => (window.exposure = 2));
  await edit('cloud.jpg', 'Cancel');
  assert.ok((await button('local.jpg').boundingBox()).x < (await button('cloud.jpg').boundingBox()).x);
  await page.evaluate(() => delete localStorage.offline);
  await page.reload();
  await button('rendered.jpg').waitFor();
  await recent(2);
  await button('rendered.jpg').waitFor();
  assert.ok((await button('local.jpg').boundingBox()).x < (await button('rendered.jpg').boundingBox()).x);
  assert.equal(await button('cloud.jpg').count(), 0);
  await button('rendered.jpg').tap();
  await page.getByRole('dialog', { name: 'rendered.jpg' }).waitFor();
  await back();
  await page.getByRole('heading', { name: 'Recently edited' }).waitFor();
  await page.evaluate(() => (localStorage.scope = 'work'));
  await page.reload();
  await button('cloud.jpg').waitFor();
  await recent(1);
  await button('local.jpg').waitFor();
  assert.equal(await button('rendered.jpg').count(), 0);
});

test('saved external edits reopen through the document grant and handle lost access', async (t) => {
  const { page, button, back, recent } = await start(t);
  await button('Menu').tap();
  await button('Open photo').tap();
  await button('Choose file').tap();
  const editor = page.getByRole('dialog', { name: 'Edit Image' });
  await editor.getByRole('button', { name: 'Export', disabled: false }).waitFor();
  for (const name of ['Tools', 'Auto Adjust', 'Confirm']) await button(name).tap();
  await editor.getByRole('button', { name: 'Export', disabled: false }).waitFor();
  await back();
  await editor.waitFor({ state: 'hidden' });
  await page.reload();
  await recent(1);
  await button('card.NEF').tap();
  await button('Edit Image').tap();
  await editor.getByRole('button', { name: 'Export', disabled: false }).waitFor();
  await back();
  await editor.waitFor({ state: 'hidden' });
  await page.evaluate(() => (window.denied = true));
  await button('Edit Image').tap();
  await page.getByRole('alert').filter({ hasText: 'Could not open photo' }).waitFor();
  await back();
  await button('Edit Image').waitFor();
  await back();
  await button('card.NEF').waitFor();
});

test('publishing a device edit changes its location and an independent stack version stays addressable', async (t) => {
  const { page, button, back, edit, recent } = await start(t);
  await page.evaluate(() => (localStorage.scope = 'home'));
  await page.reload();
  await button('cloud.jpg').waitFor();
  await edit('local.jpg');
  await edit('other.jpg');
  await button('local.jpg').tap();
  await button('Edit Image').tap();
  await button('Export').tap();
  await page.getByRole('button', { name: /Save to Immich/ }).tap();
  await page.getByRole('button', { name: /Save to Immich/ }).waitFor({ state: 'hidden' });
  await page.getByRole('dialog',{name:'rendered.jpg'}).waitFor();
  await button('Edit Image').waitFor();
  await back();
  await recent(2);
  await button('rendered.jpg').waitFor();
  assert.ok((await button('other.jpg').boundingBox()).x < (await button('rendered.jpg').boundingBox()).x);
  assert.equal(await button('local.jpg').count(), 0);
  await page.evaluate(() => (window.exposure = 2));
  await edit('rendered.jpg', 'Confirm', true);
  await button('later.jpg').waitFor();
  await button('rendered.jpg').tap();
  await page.getByRole('dialog', { name: 'rendered.jpg' }).waitFor();
  await back();
  await button('later.jpg').tap();
  await page.getByRole('dialog', { name: 'later.jpg' }).waitFor();
});

test('a failed save creates no entry and a missing original cannot be edited', async (t) => {
  const { page, button, back, edit, recent } = await start(t);
  await page.evaluate(() => (window.saveFailed = true));
  await button('local.jpg').tap();
  await button('Edit Image').tap();
  for (const name of ['Tools', 'Auto Adjust', 'Confirm']) await button(name).tap();
  await page.getByText('Could not save changes').waitFor();
  await button('Cancel').tap();
  await back();
  await button('Edit Image').waitFor();
  await back();
  await recent(0);
  await page.getByText('No photos', { exact: true }).waitFor();
  await button('Photos').tap();
  await page.evaluate(() => (window.saveFailed = false));
  await edit('other.jpg');
  await page.evaluate(() => (localStorage.removed = 'yes'));
  await page.reload();
  await recent(1);
  await button('other.jpg').tap();
  await page.getByRole('alert').filter({ hasText: 'Could not open photo' }).waitFor();
  assert.equal(await button('Edit Image').count(), 0);
  await back();
  await button('other.jpg').waitFor();
});

test('Back waits for a confirmed save, keeps a failure open and returns to a marked edit after retry', async (t) => {
  const { page, button, back } = await start(t);
  await button('local.jpg').tap();
  await button('Zoom In').tap();
  const preview = page.getByAltText('local.jpg', { exact: true });
  const zoom = await preview.boundingBox();
  await button('Edit Image').tap();
  await page.evaluate(() => {
    window.delaySave = true;
    window.saveFailed = true;
  });
  for (const name of ['Tools', 'Auto Adjust', 'Confirm']) await button(name).tap();
  await page.waitForFunction(() => !!window.finishSave);
  await back();
  await page.evaluate(() => window.finishSave());
  await page.getByText('Could not save changes').waitFor();
  await page.evaluate(() => {
    window.saveFailed = false;
    window.finishSave = undefined;
  });
  await button('Confirm').tap();
  await page.waitForFunction(() => !!window.finishSave);
  await back();
  await page.evaluate(() => window.finishSave());
  await button('Edit Image').waitFor();
  await page.getByRole('dialog', { name: 'local.jpg' }).getByRole('img', { name: 'Edited', exact: true }).waitFor();
  assert.deepEqual(await preview.boundingBox(), zoom);
  await back();
  await back();
  await page.reload();
  await page.getByRole('img', { name: 'Edited', exact: true }).waitFor();
  await button('local.jpg').tap();
  await preview.evaluate((img) => img.decode());
  assert.equal(await preview.evaluate((img) => img.naturalWidth), 120);
});

for(const after of ['unchanged','swipe','newer edit']) {
  test('a delayed export switches only its originating viewer after '+after, async t=>{
    const {page,button,back}=await start(t);
    await page.evaluate(()=>{localStorage.scope='home';localStorage.offline='yes';});
    await page.reload();
    await button('cloud.jpg').tap();
    const editor=page.getByRole('dialog',{name:'Edit Image'});
    async function commit() {
      await button('Edit Image').tap();
      await editor.getByRole('button',{name:'Export',disabled:false}).waitFor();
      for(const name of ['Tools','Auto Adjust','Confirm'])await button(name).tap();
      await editor.getByRole('button',{name:'Export',disabled:false}).waitFor();
    }
    await commit();
    await button('Export').tap();
    await button('Save').tap();
    await editor.waitFor({state:'hidden'});
    if (after==='swipe'){
      await page.mouse.move(70,270);
      await page.mouse.down();
      await page.mouse.move(240,270);
      await page.mouse.up();
      await page.getByRole('dialog',{name:'local.jpg'}).waitFor();
    }
    if(after==='newer edit'){
      await page.evaluate(()=>window.exposure=2);
      await commit();
      await back();
      await editor.waitFor({state:'hidden'});
    }
    await page.evaluate(()=>{ delete localStorage.offline; window.dispatchEvent(new Event('immich-resume')); });
    await page.locator('[data-remote="rendered"]').first().waitFor({state:'attached'});
    const expected=after==='swipe'?'local.jpg':after==='newer edit'?'cloud.jpg':'rendered.jpg';
    await page.getByRole('dialog',{name:expected}).waitFor();
    await page.evaluate(()=>window.dispatchEvent(new Event('immich-resume')));
    await back();
    await button('rendered.jpg').waitFor();
    assert.equal(await button('rendered.jpg').count(),1);
  });
}

test('an original opened before the next library scan is fitted and rendered without the local edit', async (t) => {
  const { page, button, edit } = await start(t);
  await edit('local.jpg');
  await button('local.jpg').tap();
  const dialog = page.getByRole('dialog', { name: 'local.jpg' });
  const image = dialog.getByAltText('local.jpg', { exact: true });
  const fitted = await image.boundingBox();
  await button('Zoom In').tap();
  await dialog.getByRole('button', { name: 'Stack', exact: true }).tap();
  await button('Original · local.jpg').tap();
  await button('Leave stack').waitFor();
  await image.evaluate((img) => img.decode());
  assert.deepEqual(await page.evaluate(() => window.unadjustedPreview), ['/photos/local.jpg', {}]);
  const area = await dialog.locator('.viewer-area').boundingBox();
  const original = await image.boundingBox();
  assert.equal(original.width, fitted.width);
  assert.equal(original.height, fitted.height);
  assert.ok(Math.abs(original.y + original.height / 2 - (area.y + area.height / 2)) < 1);
  assert.equal(await dialog.getByRole('img', { name: 'Edited' }).count(), 0);
});
