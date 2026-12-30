const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

function installBackend() {
  const items = ['lake', 'peak'].map((id) => ({
    id,
    originalFileName: id + '.jpg',
    fileCreatedAt: '2026-01-01T10:00:00Z',
    width: 100,
    height: 75,
    version: '1',
  }));
  const albums = JSON.parse(localStorage.getItem('testServer')) ?? [
    { id: 'travel', albumName: 'Travel', editable: true, ids: ['lake', 'peak'] },
    { id: 'prints', albumName: 'Prints', editable: true, ids: ['peak'] },
    { id: 'archive', albumName: 'Archive', editable: false, ids: ['lake'] },
  ];
  const image = new Promise((resolve) => {
    document.createElement('canvas').toBlob((blob) => resolve(blob.arrayBuffer()));
  });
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
          return { items, scope: 'photos', more: false, userName: 'test', version: '1', offline: false };
        case 'mobile_immich_albums':
          return albums
            .filter(({ ids }) => !args.assetId || ids.includes(args.assetId))
            .map(({ ids, ...album }) => ({ ...album, assetCount: ids.length }));
        case 'mobile_immich_create_album': {
          const created = { id: 'new', albumName: args.name, editable: true, assetCount: 0 };
          albums.push({ ...created, ids: [] });
          localStorage.setItem('testServer', JSON.stringify(albums));
          return created;
        }
        case 'mobile_immich_membership': {
          const album = albums.find(({ id }) => id === args.albumId);
          if (!album?.editable || args.scope !== 'photos' || window.denied === args.assetId) throw 'forbidden';
          if (args.member) album.ids.push(args.assetId);
          else album.ids = album.ids.filter((id) => id !== args.assetId);
          localStorage.setItem('testServer', JSON.stringify(albums));
          return args.member;
        }
        case 'mobile_immich_page': {
          const album = albums.find(({ id }) => id === args.albumId);
          return { items: items.filter(({ id }) => album?.ids.includes(id)), more: false };
        }
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'mobile_immich_favorite':
          return false;
        case 'mobile_immich_thumbnail':
          return image;
        case 'mobile_immich_pin_status':
          return null;
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: 'en' };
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
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(installBackend);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.addStyleTag({ content: 'html { font-size: 125% !important }' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  return { page, button };
}

test('the viewer shows album membership, including read-only albums, before and inside the picker', async (t) => {
  const { page, button } = await start(t);
  await button('lake.jpg').tap();
  const viewer = page.getByRole('dialog', { name: 'lake.jpg' });
  await viewer.getByText('Travel · Archive', { exact: true }).waitFor();
  await button('Album').tap();
  const picker = page.getByRole('dialog', { name: 'Select albums' });
  await picker.waitFor();
  assert.equal(await button('Travel').getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Prints').getAttribute('aria-pressed'), 'false');
  assert.equal(await button('Archive').getAttribute('aria-pressed'), 'true');
  assert(await button('Archive').isDisabled());
  await page.evaluate(() => window.__handleAndroidBack());
  await picker.waitFor({ state: 'detached' });
  assert(await viewer.isVisible());
});

test('adding a photo updates the album, its count and the viewer across reload', async (t) => {
  const { page, button } = await start(t, 48);
  await button('Albums').tap();
  await button('Prints').getByText('1', { exact: true }).waitFor();
  await button('Photos').tap();
  await button('lake.jpg').tap();
  await button('Album').tap();
  await button('Prints').tap();
  await page.getByText('Added to “Prints”').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Albums').tap();
  await button('Prints').getByText('2', { exact: true }).waitFor();
  await page.reload();
  await button('Albums').tap();
  await button('Prints').tap();
  await button('lake.jpg').tap();
  await button('Album').tap();
  assert.equal(await button('Prints').getAttribute('aria-pressed'), 'true');
});

test('creation survives a denied assignment and the photo remains in the gallery', async (t) => {
  const { page, button } = await start(t);
  await page.evaluate(() => {
    window.denied = 'peak';
  });
  await button('peak.jpg').tap();
  await button('Album').tap();
  await page.getByRole('textbox', { name: 'Album name' }).fill('  Portfolio  ');
  await button('Create and add').tap();
  const error = page.getByRole('alert');
  await error.filter({ hasText: /required permissions/ }).waitFor();
  assert.match(await error.innerText(), /Portfolio/);
  await page.reload();
  await button('peak.jpg').waitFor();
  await button('Albums').tap();
  await button('Portfolio').getByText('0', { exact: true }).waitFor();
});
