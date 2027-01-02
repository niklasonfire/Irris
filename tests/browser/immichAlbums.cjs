const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { longPress } = require('./selectionGesture.cjs');

function installBackend(mixed) {
  const items = ['lake', 'peak'].map((id) => ({
    id,
    originalFileName: id + '.jpg',
    fileCreatedAt: '2026-01-01T10:00:00Z',
    width: 100,
    height: 75,
    version: '1',
  }));
  if (mixed) {
    for (let i = 3; i <= 7; i++) items.push({ ...items[0], id: String(i), originalFileName: i + '.jpg' });
  }
  const ambiguous = mixed === 'ambiguous';
  if (ambiguous) items[0].checksum = 'd'.repeat(40);
  if (!mixed) items[0].checksum = 'a'.repeat(40);
  window.albumWrites = [];
  window.albumChecks = [];
  const albums = JSON.parse(localStorage.getItem('testServer')) ?? [
    { id: 'travel', albumName: 'Travel', editable: true, ids: ['lake', 'peak'] },
    { id: 'prints', albumName: 'Prints', editable: true, ids: ['peak'] },
    { id: 'archive', albumName: 'Archive', editable: false, ids: ['lake'] },
  ];
  window.changedMembership = (id) => albums.find((album) => album.id === id).ids.push('lake');
  window.revokeAlbum = (id) => {
    albums.find((album) => album.id === id).editable = false;
  };
  const offline = () => localStorage.getItem('testOffline') === 'true';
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
          return {
            items,
            scope: 'photos',
            sessionId: ambiguous ? 'client' : undefined,
            more: false,
            userName: 'test',
            version: '1',
            offline: offline(),
          };
        case 'mobile_immich_matches': {
          const first = { ...items[0], owned: true, state: 'timeline' };
          return {
            complete: true,
            preferences: window.preferred,
            copies: [first, { ...first, id: 'copy', originalFileName: 'copy.jpg', albums: ['Travel'] }],
          };
        }
        case 'mobile_immich_preference':
          window.preferred = { [args.checksum]: args.assetId };
          return;
        case 'list_images_recursive':
          return mixed ? [8, 9, 10].map((id) => ({ path: '/photos/' + id + '.jpg', modified: 1760000000 })) : [];
        case 'mobile_gallery_checksums':
          return Object.fromEntries([8, 9, 10].map((id) => ['/photos/' + id + '.jpg', id.toString(16).repeat(40)]));
        case 'mobile_immich_transfer_wifi':
          return true;
        case 'mobile_immich_upload_original': {
          const id = args.path.slice(8, -4);
          window.albumWrites.push('upload ' + id);
          const photo = {
            ...items[0],
            id,
            originalFileName: id + '.jpg',
            checksum: Number(id).toString(16).repeat(40),
          };
          items.push(photo);
          return { photo, existing: false };
        }
        case 'mobile_immich_albums': {
          const key = 'fixtureCache.' + (args.assetId ?? '');
          if (args.offline) {
            const saved = localStorage.getItem(key);
            if (!saved) throw 'offline';
            return JSON.parse(saved);
          }
          if (offline()) throw 'offline';
          const result = albums
            .filter(({ ids }) => !args.assetId || ids.includes(args.assetId))
            .map(({ ids, ...album }) => ({ ...album, assetCount: ids.length }));
          localStorage.setItem(key, JSON.stringify(result));
          return result;
        }
        case 'mobile_immich_create_album': {
          window.albumWrites.push('create ' + args.name);
          const created = { id: 'new', albumName: args.name, editable: true, assetCount: 0 };
          albums.push({ ...created, ids: [] });
          localStorage.setItem('testServer', JSON.stringify(albums));
          return created;
        }
        case 'mobile_immich_membership': {
          if (offline()) throw 'offline';
          const album = albums.find(({ id }) => id === args.albumId);
          if (args.member === undefined) window.albumChecks.push([args.scope, args.albumId, args.assetId, args.checksum]);
          if (window.replaced === args.assetId && args.checksum) throw 'changed';
          if (!album?.editable || args.scope !== 'photos' || window.denied === args.assetId) throw 'forbidden';
          if (args.member === undefined) return album.ids.includes(args.assetId);
          window.albumWrites.push([args.albumId, args.assetId]);
          if (args.member) album.ids.push(args.assetId);
          else album.ids = album.ids.filter((id) => id !== args.assetId);
          localStorage.setItem('testServer', JSON.stringify(albums));
          return args.member;
        }
        case 'mobile_immich_offline_albums': {
          const saved = albums.find(({ id }) => id === localStorage.getItem('fixturePinned'));
          if (!saved) return [];
          return [
            {
              album: { id: saved.id, albumName: saved.albumName, assetCount: saved.ids.length },
              pending: [],
              missing: [],
              cover: null,
            },
          ];
        }
        case 'mobile_immich_stacks':
          return window.singleMember ? [{ cover: items[0], members: ['lake', 'peak'] }] : [];
        case 'mobile_immich_page': {
          if (window.splitPages && args.albumId === 'travel') {
            window.splitPages.push(args.page);
            if (args.page === 2 && window.splitPages.length > 2)
              await new Promise((resolve) => {
                window.finishPage = resolve;
              });
            return { items: [items[args.page - 1]], more: args.page === 1 };
          }
          const album = albums.find(({ id }) => id === args.albumId);
          return { items: items.filter(({ id }) => album?.ids.includes(id)), more: false };
        }
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'mobile_immich_rating':
          return 0;
        case 'mobile_immich_favorite':
          return args.favorite ?? false;
        case 'mobile_immich_thumbnail':
          return image;
        case 'mobile_immich_pin_status':
          return null;
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: mixed ? 'de' : 'en' };
        default:
          return [];
      }
    },
  };
}

async function start(t, bottom = 24, mixed = false) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom } });
  page.setDefaultTimeout(6000);
  await page.addInitScript(installBackend, mixed);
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
  assert.equal(
    await page
      .getByRole('dialog', { name: 'Select albums' })
      .getByRole('button', { name: 'Archive', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  );
  assert(
    await page
      .getByRole('dialog', { name: 'Select albums' })
      .getByRole('button', { name: 'Archive', exact: true })
      .isDisabled(),
  );
  await page.evaluate(() => window.__handleAndroidBack());
  await picker.waitFor({ state: 'detached' });
  assert(await viewer.isVisible());
});

test('adding a photo updates the album, its count and the viewer across reload', async (t) => {
  const { page, button } = await start(t, 48);
  await button('Library').tap();
  await button('Prints').getByText('1 photo', { exact: true }).waitFor();
  await button('Photos').tap();
  await button('lake.jpg').tap();
  await button('Album').tap();
  await button('Prints').tap();
  await page.getByText('Added to “Prints”').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Library').tap();
  await button('Prints').getByText('2 photos', { exact: true }).waitFor();
  await page.reload();
  await button('Library').tap();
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
  await button('Library').tap();
  await button('Portfolio').getByText('0 photos', { exact: true }).waitFor();
});

test('mixed membership adds only missing photos, then undo restores the initial set', async (t) => {
  const { page, button } = await start(t, 48);
  await longPress(page, button('lake.jpg'));
  await button('Select All').tap();
  await button('Album').tap();
  assert.equal(await button('Travel').getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Prints').getAttribute('aria-pressed'), 'mixed');
  await button('Prints').tap();
  await button('Undo').tap();
  await page.getByText('Removed from “Prints”').waitFor();
  await button('Album').tap();
  assert.equal(await button('Prints').getAttribute('aria-pressed'), 'mixed');
  await button('Prints').tap();
  await page.getByText('Added to “Prints”').waitFor();
  await page.reload();
  await button('Library').tap();
  await button('Prints').getByText('2 photos', { exact: true }).waitFor();
});

test('More removes only the open album membership and refreshes the open grid and album count', async (t) => {
  const { page, button } = await start(t);
  await button('Library').tap();
  await button('Travel').tap();
  await button('lake.jpg').tap();
  await button('More').tap();
  await button('Remove from “Travel”').tap();
  await page.getByRole('dialog', { name: 'peak.jpg' }).waitFor();
  await button('Close').tap();
  await button('peak.jpg').waitFor();
  await button('lake.jpg').waitFor({ state: 'hidden' });
  await button('Back').tap();
  await button('Travel').getByText('1 photo', { exact: true }).waitFor();
  await page.reload();
  await button('lake.jpg').tap();
  await button('Album').tap();
  assert.equal(await button('Travel').getAttribute('aria-pressed'), 'false');
  assert.equal(
    await page
      .getByRole('dialog', { name: 'Select albums' })
      .getByRole('button', { name: 'Archive', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  );
});

test('two album changes made offline survive restart and refresh the pinned album on reconnect', async (t) => {
  const { page, button } = await start(t);
  await page.evaluate(() => localStorage.setItem('fixturePinned', 'travel'));
  await button('lake.jpg').tap();
  await button('Album').tap();
  await button('Prints').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await page.evaluate(() => {
    localStorage.setItem('testOffline', 'true');
    window.dispatchEvent(new Event('offline'));
  });
  await page.getByRole('dialog').getByText('Offline').waitFor();
  await button('Album').tap();
  await button('Prints').tap();
  await page.getByText('Prints · Pending sync').waitFor();
  await button('Album').tap();
  await button('Travel').tap();
  await page.getByText('Travel · Pending sync').waitFor();
  await page.reload();
  await button('lake.jpg').tap();
  await button('Album').tap();
  assert.equal(await button('Prints').getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Travel').getAttribute('aria-pressed'), 'false');
  assert(await button('Create and add').isDisabled());
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Close').tap();
  await button('Library').tap();
  await button('Travel').getByText('2 / 2', { exact: true }).waitFor();
  await page.evaluate(() => {
    localStorage.setItem('testOffline', 'false');
    window.dispatchEvent(new Event('online'));
  });
  await button('Travel').getByText('1 / 1', { exact: true }).waitFor();
  await button('Prints').getByText('2 photos', { exact: true }).waitFor();
  await page.reload();
  await button('lake.jpg').tap();
  await button('Album').tap();
  assert.equal(await button('Prints').getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Travel').getAttribute('aria-pressed'), 'false');
});

test('revoked rights during replay report the rejected change and restore actual membership', async (t) => {
  const { page, button } = await start(t);
  await button('Library').tap();
  await button('Travel').tap();
  await button('lake.jpg').tap();
  await page.getByText('Travel · Archive').waitFor();
  await page.evaluate(() => {
    localStorage.setItem('testOffline', 'true');
    window.dispatchEvent(new Event('offline'));
  });
  await page.getByRole('dialog').getByText('Offline').waitFor();
  await button('More').tap();
  await button('Remove from “Travel”').tap();
  await page.getByText('Travel · Pending sync').waitFor();
  await page.evaluate(() => {
    window.denied = 'lake';
    localStorage.setItem('testOffline', 'false');
    window.dispatchEvent(new Event('online'));
  });
  await page
    .getByRole('alert')
    .filter({ hasText: /required permissions/ })
    .waitFor();
  await page.getByText('Travel · Archive').waitFor();
  assert.deepEqual(await page.evaluate(() => window.albumChecks), [['photos', 'travel', 'lake', 'a'.repeat(40)]]);
  assert.deepEqual(await page.evaluate(() => window.albumWrites), []);
  await page.reload();
  await button('Library').tap();
  await button('Travel').getByText('2 photos', { exact: true }).waitFor();
});

for (const bottom of [24, 48]) {
  test('the album picker fits 320 px at 125% with a ' + bottom + ' px navigation inset', async (t) => {
    const { page, button } = await start(t, bottom);
    await button('lake.jpg').tap();
    await page.getByText('Travel · Archive', { exact: true }).waitFor();
    await button('Album').tap();
    await button('Prints').waitFor();
    const picker = page.getByRole('dialog', { name: 'Select albums' });
    const targets = await picker
      .locator('button,input')
      .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
    assert.equal(targets.length, 6);
    for (const { x, y, width, height } of targets) {
      assert.ok(width >= 48 && height >= 48, JSON.stringify({ width, height }));
      assert.ok(x >= 0 && x + width <= 320);
      assert.ok(y >= 24 && y + height <= 640 - bottom);
    }
    if (process.env.ALBUM_SCREENSHOTS)
      await page.screenshot({ path: process.env.ALBUM_SCREENSHOTS + '/picker-' + bottom + '.png' });
  });
}

test('creating a shared selection reports partial assignment and retries only the missing photo', async (t) => {
  const { page, button } = await start(t);
  await page.evaluate(() => {
    window.denied = 'peak';
  });
  await longPress(page, button('lake.jpg'));
  await button('Select All').tap();
  await button('Album').tap();
  await button('Create new album').tap();
  await page.getByRole('textbox', { name: 'Album name' }).fill('Autumn');
  await button('Next').tap();
  const failure = page.getByRole('alert').filter({ hasText: 'Autumn' });
  await failure.waitFor();
  assert.match(await failure.innerText(), /peak.jpg/);
  assert.doesNotMatch(await failure.innerText(), /lake.jpg/);
  await page.evaluate(() => {
    window.denied = undefined;
  });
  await button('Retry').tap();
  await page.getByText('Added to “Autumn”').waitFor();
  await page.reload();
  await button('Library').tap();
  await button('Autumn').getByText('2 photos', { exact: true }).waitFor();
});

test('the first offline picker can remove a known album without assuming unknown memberships', async (t) => {
  const { page, button } = await start(t);
  await button('lake.jpg').tap();
  await page.getByText('Travel · Archive').waitFor();
  await page.evaluate(() => {
    localStorage.setItem('testOffline', 'true');
    window.dispatchEvent(new Event('offline'));
  });
  await page.getByRole('dialog').getByText('Offline').waitFor();
  await button('Album').tap();
  await button('Travel').tap();
  await page.getByText('Travel · Pending sync').waitFor();
  await page.reload();
  await button('lake.jpg').tap();
  await button('Album').tap();
  assert.equal(await button('Travel').getAttribute('aria-pressed'), 'false');
  assert.equal(await button('Prints').count(), 0);
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Close').tap();
  await button('peak.jpg').tap();
  await button('Album').tap();
  await page.getByRole('button', { name: /No connection to Immich/ }).waitFor();
  assert.equal(await button('Travel').count(), 0);
});

test('favorite and album changes keep both undo targets usable without moving the photo', async (t) => {
  const { page, button } = await start(t, 48);
  await button('lake.jpg').tap();
  const viewer = page.getByRole('dialog', { name: 'lake.jpg' });
  await viewer.getByText('Travel · Archive', { exact: true }).waitFor();
  const photo = viewer.locator('.viewer-area img').last();
  await photo.evaluate((img) => img.decode());
  const frame = await photo.boundingBox();
  await button('Favorite').tap();
  const favorite = viewer.getByRole('status').filter({ hasText: 'Added to favorites' });
  await favorite.waitFor();
  await button('Album').tap();
  await button('Prints').tap();
  const album = viewer.getByRole('status').filter({ hasText: 'Added to “Prints”' });
  await album.waitFor();
  const first = await favorite.boundingBox();
  const second = await album.boundingBox();
  assert.ok(first.y + first.height <= second.y || second.y + second.height <= first.y);
  assert.deepEqual(await photo.boundingBox(), frame);
  await favorite.getByRole('button', { name: 'Undo' }).tap();
  await viewer.getByText('Removed from favorites').waitFor();
  assert.equal(await button('Favorite').getAttribute('aria-pressed'), 'false');
  await album.getByRole('button', { name: 'Undo' }).tap();
  await viewer.getByText('Removed from “Prints”').waitFor();
});

test('an album containing only one stack member targets that member even if the cover is elsewhere', async (t) => {
  const { page, button } = await start(t);
  await page.addInitScript(() => {
    window.singleMember = true;
  });
  await page.reload();
  await button('Library').tap();
  await button('Prints').tap();
  await longPress(page, button('peak.jpg'));
  await button('More').tap();
  await button('Remove from “Prints”').tap();
  await page.waitForFunction(() =>
    JSON.parse(localStorage.testServer ?? '[]').some((a) => a.id === 'prints' && a.ids.length === 0),
  );
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.testServer)[0].ids), ['lake', 'peak']);
});

test('selection on a second album page remains actionable while its membership refreshes', async (t) => {
  const { page, button } = await start(t);
  await page.evaluate(() => {
    window.splitPages = [];
  });
  await button('Library').tap();
  await button('Travel').tap();
  await button('peak.jpg').waitFor();
  await longPress(page, button('peak.jpg'));
  await button('Album').tap();
  await button('Prints').tap();
  await page.waitForFunction(() => window.finishPage);
  assert.equal(await button('peak.jpg').getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => window.finishPage());
  await button('Favorite').tap();
  await page.getByText('Added to favorites').waitFor();
});

test('Library opens empty albums and returns through All at the same scroll position', async (t) => {
  const { page, button } = await start(t);
  await page.evaluate(() => {
    const albums = Array.from({ length: 20 }, (_, i) => ({ id: String(i), albumName: 'Trip ' + i, ids: [] }));
    localStorage.setItem('testServer', JSON.stringify(albums));
  });
  await page.reload();
  await button('lake.jpg').waitFor();
  await button('Library').tap();
  await button('Trip 19').scrollIntoViewIfNeeded();
  await button('Trip 19').getByText('0 photos').waitFor();
  const original = await button('Trip 19').boundingBox();
  await button('All · Albums').tap();
  await button('Trip 19').scrollIntoViewIfNeeded();
  const row = await button('Trip 19').boundingBox();
  await button('Trip 19').tap();
  await page.getByText('No images in this album.').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Back').waitFor();
  assert.deepEqual(await button('Trip 19').boundingBox(), row);
  await button('Back').tap();
  await button('All · Albums').waitFor();
  assert.deepEqual(await button('Trip 19').boundingBox(), original);
  await page.evaluate(() => window.__handleAndroidBack());
  await button('lake.jpg').waitFor();
});

test('the Library tab returns to the overview from an album or another tab', async (t) => {
  const { button } = await start(t);
  await button('Library').tap();
  await button('Travel').tap();
  await button('peak.jpg').waitFor();
  await button('Library').tap();
  await button('All · Albums').waitFor();
  await button('Travel').tap();
  await button('Photos').tap();
  await button('Library').tap();
  await button('Travel').waitFor();
});

test('offline startup exposes the pinned album and archive, then restores the complete list', async (t) => {
  const { page, button } = await start(t);
  await page.evaluate(() => {
    localStorage.setItem('testOffline', 'true');
    localStorage.setItem('fixturePinned', 'travel');
  });
  await page.reload();
  await button('Library').tap();
  await button('Travel').getByText('2 / 2', { exact: true }).waitFor();
  assert.equal(await button('Prints').count(), 0);
  await button('Travel').tap();
  await button('lake.jpg').waitFor();
  await button('Back').tap();
  await button('Archive').tap();
  await button('Back').tap();
  await page.evaluate(() => {
    localStorage.setItem('testOffline', 'false');
    window.dispatchEvent(new Event('online'));
  });
  await button('Prints').waitFor();
});

test('mixed album confirmation names the three uploads, then assigns all ten once and retries without uploading', async (t) => {
  const { page, button } = await start(t, 48, true);
  await button('8.jpg').waitFor();
  await longPress(page, button('lake.jpg'));
  await button('Alle auswählen').tap();
  await page.getByText('10 ausgewählt').waitFor();
  await button('Album').tap();
  await button('Prints').tap();
  await page.getByText('3 von 10 nur auf dem Handy').waitFor();
  await page.getByText('Anschließend werden alle 10 Fotos zum Album „Prints“ hinzugefügt.').waitFor();
  await button('Abbrechen').tap();
  assert.deepEqual(await page.evaluate(() => window.albumWrites), []);
  await button('Album').tap();
  await button('Neues Album erstellen').tap();
  await page.getByRole('textbox', { name: 'Albumname' }).fill('Küste');
  await button('Weiter').tap();
  assert.deepEqual(await page.evaluate(() => window.albumWrites), []);
  await page.evaluate(() => {
    window.denied = 'peak';
  });
  if (process.env.ALBUM_SCREENSHOTS) await page.screenshot({ path: process.env.ALBUM_SCREENSHOTS + '/mixed.png' });
  await button('3 hochladen · alle 10 zuordnen').tap();
  await page.getByText('3 neu · 0 bereits eingeplant').waitFor();
  await page.getByRole('button', { name: /Übertragung.*Küste/ }).tap();
  await button('Erneut versuchen').waitFor();
  const first = await page.evaluate(() => window.albumWrites);
  assert.deepEqual(first.slice(0, 3).sort(), ['upload 10', 'upload 8', 'upload 9']);
  assert.equal(first[3], 'create Küste');
  assert.equal(first.length, 13);
  await page.reload();
  await button('Menü').tap();
  await button('Übertragungen').tap();
  await page.getByRole('button', { name: /Album konnte nicht aktualisiert werden/ }).tap();
  await button('Erneut versuchen').tap();
  await button('In Fotos ansehen').waitFor();
  assert.deepEqual(await page.evaluate(() => window.albumWrites), [['new', 'peak']]);
  assert.deepEqual(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem('testServer'))
        .find((a) => a.id === 'new')
        .ids.sort(),
    ),
    ['10', '3', '4', '5', '6', '7', '8', '9', 'lake', 'peak'],
  );
  await button('In Fotos ansehen').tap();
  await button('Bibliothek').tap();
  await button('Küste').getByText('10 Fotos', { exact: true }).waitFor();
});

test('library view starts in Hybrid and survives restart independently of Fokus', async (t) => {
  const { page, button } = await start(t, 48, true);
  async function settings() {
    await button('Menü').tap();
    await button('Einstellungen').tap();
    await page.getByRole('group', { name: 'Bibliotheksansicht' }).waitFor();
  }
  await button('Bibliothek').tap();
  await button('Travel').waitFor();
  await settings();
  assert.equal(await button('Hybrid').getAttribute('aria-pressed'), 'true');
  await button('Fokus').tap();
  for (const view of ['Kompakt', 'Fotografisch', 'Hybrid']) {
    await button(view).tap();
    assert.equal(await button('Fokus').getAttribute('aria-pressed'), 'true');
    await button('Zurück').tap();
    await button('Travel').waitFor();
    const first = await button('Travel').boundingBox();
    const second = await button('Prints').boundingBox();
    if (view === 'Kompakt') {
      assert.equal(first.width, second.width);
      assert.ok(first.y + first.height <= second.y);
      assert.equal(await button('Archive').count(), 0);
      await button('Alle · Alben').tap();
      await button('Archive').waitFor();
      await button('Zurück').tap();
    } else if (view === 'Fotografisch') {
      assert.ok(first.width > second.width);
      assert.equal(second.y, (await button('Archive').boundingBox()).y);
    } else {
      assert.equal(first.y, second.y);
      assert.ok((await button('Archive').boundingBox()).x + first.width > 320);
      // Older Android WebViews need the WebKit rule as well as scrollbar-width.
      assert.equal(
        await button('Travel').evaluate((tile) => getComputedStyle(tile.parentElement, '::-webkit-scrollbar').display),
        'none',
      );
    }
    await button('Travel').tap();
    await button('lake.jpg').waitFor();
    await page.reload();
    await button('Bibliothek').tap();
    await settings();
    assert.equal(await button(view).getAttribute('aria-pressed'), 'true');
    assert.equal(await button('Fokus').getAttribute('aria-pressed'), 'true');
    await button('Nur Fortschritt').tap();
    assert.equal(await button(view).getAttribute('aria-pressed'), 'true');
    await button('Fokus').tap();
    await page.evaluate(() => window.__handleAndroidBack());
    await button('Travel').waitFor();
    assert.equal(await button('Travel').getAttribute('aria-description'), '2 Fotos');
    await settings();
  }
});

test('mixed album consent does not survive a revoked role and preserves the original selection', async (t) => {
  const { page, button } = await start(t, 18, true);
  await button('8.jpg').waitFor();
  await longPress(page, button('lake.jpg'));
  await button('Alle auswählen').tap();
  await page.getByText('10 ausgewählt').waitFor();
  await button('Album').tap();
  await button('Prints').tap();
  await page.evaluate(() => window.revokeAlbum('prints'));
  await button('3 hochladen · alle 10 zuordnen').tap();
  await page.getByText(/Das Ziel hat sich geändert/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.albumWrites), []);
  await button('Abbrechen').tap();
  await page.getByText('10 ausgewählt').waitFor();
});

test('ambiguous album target is chosen explicitly and stays separate from the three new originals', async (t) => {
  const { page, button } = await start(t, 48, 'ambiguous');
  await button('8.jpg').waitFor();
  await longPress(page, button('lake.jpg'));
  await button('Alle auswählen').tap();
  await button('Album').tap();
  await button('Neues Album erstellen').tap();
  await page.getByRole('textbox', { name: 'Albumname' }).fill('Grün');
  await button('Weiter').tap();
  await button('Kopie wählen').waitFor();
  assert.equal(await button('3 hochladen · alle 9 zuordnen').isDisabled(), true);
  if (process.env.ALBUM_SCREENSHOTS)
    await page.screenshot({ path: process.env.ALBUM_SCREENSHOTS + '/mixed-choice.png' });
  await button('Kopie wählen').tap();
  await page.getByRole('button', { name: /Travel.*copy.jpg/ }).tap();
  await button('Kopie übernehmen').tap();
  await button('3 hochladen · alle 10 zuordnen').tap();
  await page.getByText(/Das Ziel hat sich geändert/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.albumWrites), []);
  await button('3 hochladen · alle 10 zuordnen').tap();
  await page.waitForFunction(() => window.albumWrites.length === 14);
  const writes = await page.evaluate(() => window.albumWrites);
  assert.deepEqual(
    writes
      .slice(4)
      .map(([, id]) => id)
      .sort(),
    ['10', '3', '4', '5', '6', '7', '8', '9', 'copy', 'peak'],
  );
});

for (const replaced of [false, true]) {
  test('offline album replay skips a ' + (replaced ? 'replaced original' : 'membership already applied'), async (t) => {
    const { page, button } = await start(t);
    await button('lake.jpg').tap();
    await button('Album').tap();
    await button('Prints').waitFor();
    await page.evaluate(() => window.__handleAndroidBack());
    await page.evaluate(() => {
      localStorage.setItem('testOffline', 'true');
      window.dispatchEvent(new Event('offline'));
    });
    await page.getByRole('dialog').getByText('Offline').waitFor();
    await button('Album').tap();
    await button('Prints').tap();
    await page.getByText('Prints · Pending sync').waitFor();
    await page.reload();
    await button('lake.jpg').waitFor();
    await page.evaluate((replaced) => {
      if (replaced) window.replaced = 'lake';
      else window.changedMembership('prints');
      localStorage.setItem('testOffline', 'false');
      window.dispatchEvent(new Event('online'));
    }, replaced);
    if (replaced) await page.getByRole('alert').filter({ hasText: 'lake.jpg' }).waitFor();
    else {
      await page.waitForFunction(() => window.albumChecks.length);
      await button('lake.jpg').tap();
      await button('Album').tap();
      await page.getByRole('button', { name: 'Prints', pressed: true }).waitFor();
    }
    assert.deepEqual(await page.evaluate(() => window.albumChecks), [['photos', 'prints', 'lake', 'a'.repeat(40)]]);
    assert.deepEqual(await page.evaluate(() => window.albumWrites), []);
  });
}
