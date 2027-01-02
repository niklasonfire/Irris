const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { longPress } = require('./selectionGesture.cjs');

function installBackend({
  names,
  favorites = [],
  pins = [],
  albumPins = [],
  offline,
  denied,
  failures = {},
  stack,
  archived = false,
  catalog = false,
  language = 'en',
}) {
  const photos = names.map((id) => ({
    id,
    originalFileName: id + '.jpg',
    checksum: catalog ? id[0].repeat(40) : undefined,
    fileCreatedAt: '2026-01-01T10:00:00Z',
    version: '1',
    archived: id === denied ? null : archived,
    favorite: favorites.includes(id),
  }));
  window.online = !offline;
  window.writes = [];
  const server = JSON.parse(localStorage.getItem('photos') ?? JSON.stringify(photos));
  const individual = new Set(JSON.parse(localStorage.getItem('pins') ?? JSON.stringify(pins)));
  let callback = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return { serverUrl: 'https://immich.example.org' };
        case 'mobile_immich_connect':
          return {
            sessionId: catalog ? 'client' : undefined,
            items: server.filter((p) => !p.archived && !p.trashed),
            scope: sessionStorage.getItem('scope') ?? 'photos',
            more: false,
            offline: !window.online,
          };
        case 'mobile_immich_matches':
          return {
            complete: true,
            copies: server.map((photo) => ({
              ...photo,
              owned: photo.archived !== null,
              state: photo.trashed ? 'trash' : photo.archived ? 'archive' : 'timeline',
            })),
          };
        case 'mobile_immich_albums':
          return [{ id: 'travel', albumName: 'Travel', assetCount: server.length }];
        case 'mobile_immich_page': {
          if (args.scope === 'other') return { items: [], more: false };
          const visible = server.filter((p) =>
            args.collection === 'offline'
              ? !p.trashed && (individual.has(p.id) || albumPins.includes(p.id))
              : args.collection === 'favorites'
                ? !p.trashed && p.favorite
                : args.collection === 'trash'
                  ? p.trashed
                  : !p.trashed && (args.albumId || args.search || !!p.archived === (args.collection === 'archive')),
          );
          const begin = (args.page - 1) * 48;
          const end = begin + 48 * (args.pages ?? 1);
          return { items: visible.slice(begin, end), more: visible.length > end };
        }
        case 'mobile_immich_stacks':
          return stack ? [{ cover: server[0], members: names }] : [];
        case 'mobile_immich_stack':
          return { photos: server.filter((p) => !p.trashed), snapshots: [] };
        case 'mobile_immich_pin_status':
          return individual.has(args.photo.id) ? [] : null;
        case 'mobile_immich_unpin':
          individual.delete(args.assetId);
          localStorage.setItem('pins', JSON.stringify([...individual]));
          return;
        case 'mobile_immich_rating':
          return 0;
        case 'mobile_immich_favorite': {
          const photo = server.find(({ id }) => id === args.assetId);
          if (args.favorite !== undefined) {
            window.writes.push([args.scope, args.assetId, args.favorite]);
            if (failures[args.assetId]) throw failures[args.assetId];
            photo.favorite = args.favorite;
            localStorage.setItem('photos', JSON.stringify(server));
          }
          return photo.favorite;
        }
        case 'mobile_immich_archive': {
          if (!window.online) throw 'offline';
          const asset = server.find(({ id }) => id === args.assetId);
          if (args.archived === undefined) window.archiveCheck = [args.scope, args.assetId, args.checksum];
          if (window.archivedElsewhere && args.archived === undefined) return true;
          if (args.archived !== undefined) {
            window.writes.push([args.scope, args.assetId, args.archived]);
            if (failures[args.assetId] === 'forbidden') throw 'forbidden';
            asset.archived = args.archived;
            localStorage.setItem('photos', JSON.stringify(server));
          }
          return asset.archived;
        }
        case 'mobile_immich_trash': {
          const { assetId, scope, restore } = args;
          window.writes.push([scope, assetId, restore ? 'restore' : 'trash']);
          if (!window.online) throw 'offline';
          if (failures[assetId]) throw failures[assetId];
          const asset = server.find(({ id }) => id === assetId);
          asset.trashed = !restore;
          localStorage.setItem('photos', JSON.stringify(server));
          return asset.archived;
        }
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language };
        case 'mobile_immich_thumbnail':
          return new Promise((resolve) =>
            document.createElement('canvas').toBlob((blob) => resolve(blob.arrayBuffer())),
          );
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

async function library(t, options = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  if (options.bottom) {
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: options.bottom } });
  }
  await page.addInitScript(installBackend, { names: ['a'], ...options });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tap = (name) => button(name).tap();
  return { page, button, tap };
}

test('archive survives an offline restart, syncs and returns the last photo to the timeline', async (t) => {
  const { page, button, tap } = await library(t, { offline: true });
  await tap('a.jpg');
  await tap('More');
  await page.getByRole('dialog', { name: 'More actions' }).getByRole('button', { name: 'Archive', exact: true }).tap();
  await button('Undo').waitFor();
  await button('a.jpg').waitFor({ state: 'hidden' });
  await page.reload();
  await tap('Library');
  await tap('Archive');
  await button('a.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await page.evaluate(() => {
    window.online = true;
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(() => window.writes.length === 1);
  await tap('a.jpg');
  await tap('More');
  await tap('Unarchive');
  await button('a.jpg').waitFor({ state: 'hidden' });
  await page.getByText('No photos to show.').filter({ visible: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [
    ['photos', 'a', true],
    ['photos', 'a', false],
  ]);
  await page.reload();
  await button('a.jpg').waitFor();
});

test('trash names the Immich target, waits for confirmation and restores only the selected photo', async (t) => {
  const { page, button, tap } = await library(t);
  await tap('a.jpg');
  await tap('More');
  await tap('Move to trash');
  const dialog = page.getByRole('dialog', { name: 'Trash', exact: true });
  await dialog.getByText('a.jpg · Immich').waitFor();
  await dialog.getByText(/1.+Immich.+Device copies and other versions/).waitFor();
  await tap('Cancel');
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await tap('More');
  await tap('Move to trash');
  await dialog.getByRole('button', { name: 'Move to trash' }).tap();
  await button('Undo').waitFor();
  await button('a.jpg').waitFor({ state: 'hidden' });
  await tap('Library');
  await button('Trash').getByText('1', { exact: true }).waitFor();
  await tap('Trash');
  await tap('a.jpg');
  await tap('Restore');
  await button('a.jpg').waitFor({ state: 'hidden' });
  await page.getByText('No photos to show.').filter({ visible: true }).waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Trash').getByText('0', { exact: true }).waitFor();
  await tap('Photos');
  await button('a.jpg').waitFor();
  await page.reload();
  await button('a.jpg').waitFor();
});

test('mixed selection excludes foreign photos, names pending edits and only undoes successful moves', async (t) => {
  const { page, button, tap } = await library(t, { names: ['a', 'b', 'c'], denied: 'b', failures: { c: 'pending' } });
  await longPress(page, button('a.jpg'));
  await tap('Select All');
  await tap('More');
  await tap('Move to trash');
  await page.getByText('2 selected · Immich').waitFor();
  const confirm = page.getByRole('dialog', { name: 'Trash', exact: true });
  for (const name of ['a.jpg', 'c.jpg']) await confirm.getByText(name, { exact: true }).waitFor();
  assert.ok(await confirm.getByText('b.jpg', { exact: true }).isVisible());
  await tap('Move to trash');
  await page
    .getByRole('alert')
    .filter({ hasText: /pending edits.+c.jpg/i })
    .waitFor();
  await button('a.jpg').waitFor({ state: 'hidden' });
  assert.equal(await button('b.jpg').isVisible(), true);
  await tap('Undo');
  await button('a.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes.sort()), [
    ['photos', 'a', 'restore'],
    ['photos', 'a', 'trash'],
    ['photos', 'c', 'trash'],
  ]);
});

test('moving a stack cover exposes the remaining version, not the removed cover', async (t) => {
  const { page, button, tap } = await library(t, { names: ['cover', 'original'], stack: true });
  await tap('cover.jpg');
  await tap('More');
  await tap('Move to trash');
  await tap('Move to trash');
  await button('Undo').waitFor();
  await button('original.jpg').waitFor();
  assert.equal(await button('cover.jpg').count(), 0);
  await tap('Library');
  await tap('Trash');
  await button('cover.jpg').waitFor();
  assert.equal(await button('original.jpg').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.writes), [['photos', 'cover', 'trash']]);
});

test('after moving the last search result, Back leaves the results instead of an empty selection', async (t) => {
  const { page, button, tap } = await library(t);
  await tap('Search');
  await page.getByRole('searchbox').fill('lake');
  await page.getByRole('searchbox').press('Enter');
  await longPress(page, button('a.jpg'));
  await tap('More');
  await tap('Move to trash');
  await tap('Move to trash');
  await button('Undo').waitFor();
  await button('Photos').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await page.getByRole('searchbox').waitFor();
  await tap('Library');
  await tap('Trash');
  await longPress(page, button('a.jpg'));
  await tap('Restore');
  await button('Photos').waitFor();
  await tap('Photos');
  await button('a.jpg').waitFor();
});

test('album keeps an archived photo, even when trash is unsupported or access is denied', async (t) => {
  const { page, button, tap } = await library(t, { names: ['a', 'b'], denied: 'b', failures: { a: 'unsupported' } });
  await tap('a.jpg');
  await tap('More');
  await page.getByRole('dialog', { name: 'More actions' }).getByRole('button', { name: 'Archive', exact: true }).tap();
  await button('Undo').last().waitFor();
  await tap('Close');
  await tap('Library');
  await tap('Travel');
  await tap('a.jpg');
  await tap('More');
  await button('Unarchive').waitFor();
  await tap('Move to trash');
  await tap('Move to trash');
  await page.getByRole('alert').filter({ hasText: 'Immich trash is unavailable' }).waitFor();
  await tap('Close');
  await tap('b.jpg');
  await tap('More');
  assert.ok(await button('Archive').isDisabled());
  assert.ok(await button('Move to trash').isDisabled());
  await page.reload();
  await tap('Library');
  await tap('Archive');
  await button('a.jpg').waitFor();
  await tap('Back');
  await tap('Trash');
  assert.equal(await button('a.jpg').count(), 0);
});

test('offline trash is disabled and a denied archive replay restores the timeline', async (t) => {
  const { page, button, tap } = await library(t, { offline: true, failures: { a: 'forbidden' } });
  await tap('a.jpg');
  await tap('More');
  assert.ok(await button('Move to trash').isDisabled());
  await page.getByRole('dialog', { name: 'More actions' }).getByRole('button', { name: 'Archive', exact: true }).tap();
  await button('Undo').last().waitFor();
  await tap('Undo');
  await tap('a.jpg');
  await tap('More');
  await page.getByRole('dialog', { name: 'More actions' }).getByRole('button', { name: 'Archive', exact: true }).tap();
  await button('Undo').last().waitFor();
  await page.evaluate(() => {
    window.online = true;
    window.dispatchEvent(new Event('online'));
  });
  await page.getByRole('alert').filter({ hasText: 'required permissions' }).waitFor();
  await button('a.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [['photos', 'a', true]]);
});

for (const bottom of [24, 48]) {
  test('archive and restore at 320px with large German text and ' + bottom + 'px Android inset', async (t) => {
    const { page, button, tap } = await library(t, { bottom, language: 'de', catalog: true, favorites: ['a'], pins: ['a'] });
    await button('a.jpg').waitFor();
    assert.equal(await button('Archiv').count(), 0);
    assert.equal(await button('Papierkorb').count(), 0);
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '125%';
    });
    async function check(stage, ...buttons) {
      for (const name of buttons) {
        const target = button(name);
        await target.scrollIntoViewIfNeeded();
        const box = await target.boundingBox();
        assert.ok(box.width >= 48 && box.height >= 48, name + JSON.stringify(box));
        assert.ok(
          box.x >= 0 && box.x + box.width <= 320 && box.y + box.height <= 640 - bottom,
          name + JSON.stringify(box),
        );
      }
      if (stage === 'archive' || stage === 'trash') {
        const heading = page.getByRole('heading', { name: stage === 'archive' ? 'Archiv' : 'Papierkorb', exact: true });
        assert.ok(await heading.evaluate((title) => title.scrollWidth <= title.clientWidth));
      }
      if (process.env.ARCHIVE_CAPTURES)
        await page.screenshot({ path: process.env.ARCHIVE_CAPTURES + '/' + bottom + '-' + stage + '.png' });
    }
    await check('gallery', 'Bibliothek');
    await tap('a.jpg');
    await tap('Mehr');
    await check('menu', 'Archivieren', 'In den Papierkorb');
    await tap('Archivieren');
    await button('a.jpg').waitFor({ state: 'hidden' });
    await tap('Bibliothek');
    await check('library', 'Favoriten', 'Offline verfügbar', 'Archiv', 'Papierkorb');
    for (const [name, stage] of [
      ['Favoriten', 'favorites'],
      ['Offline verfügbar', 'offline'],
    ]) {
      await tap(name);
      await button('a.jpg').waitFor();
      await check(stage, 'Zurück', 'a.jpg');
      await page.evaluate(() => window.__handleAndroidBack());
      await button(name).waitFor();
    }
    await tap('Archiv');
    await check('archive', 'a.jpg');
    await tap('a.jpg');
    await tap('Mehr');
    await tap('In den Papierkorb');
    await check('confirmation', 'In den Papierkorb', 'Abbrechen');
    await tap('In den Papierkorb');
    await button('a.jpg').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.__handleAndroidBack());
    await tap('Papierkorb');
    await check('trash', 'a.jpg');
    await tap('a.jpg');
    await check('restore', 'Wiederherstellen');
    await tap('Wiederherstellen');
    await button('a.jpg').waitFor({ state: 'hidden' });
    await page.evaluate(() => window.__handleAndroidBack());
    await tap('Archiv');
    await button('a.jpg').waitFor();
  });
}

test('unarchiving a photo does not skip the next offset page', async (t) => {
  const { page, button, tap } = await library(t, {
    names: Array.from({ length: 97 }, (_, i) => 'p' + i),
    archived: true,
  });
  await tap('Library');
  await button('Archive').getByText('97', { exact: true }).waitFor();
  await tap('Archive');
  await tap('p0.jpg');
  await tap('More');
  await tap('Unarchive');
  await page.getByRole('dialog', { name: 'p1.jpg' }).waitFor();
  await tap('Close');
  await page.mouse.move(160, 350);
  await page.mouse.wheel(0, 8000);
  await button('p96.jpg').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Archive').getByText('96', { exact: true }).waitFor();
});

test('Favorites includes every page in the count, selection and viewer and keeps the scroll position', async (t) => {
  const favorites = Array.from({ length: 97 }, (_, i) => 'p' + i);
  const { page, button, tap } = await library(t, { names: ['other', ...favorites], favorites });
  await tap('Library');
  await button('Favorites').getByText('97').waitFor();
  await tap('Favorites');
  await longPress(page, button('p0.jpg'));
  await tap('Select All');
  await page.getByText('97 selected', { exact: true }).waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await page.mouse.move(160, 350);
  await page.mouse.wheel(0, 8000);
  await tap('p96.jpg');
  await page.getByRole('dialog', { name: 'p96.jpg' }).waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('p96.jpg').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Favorites').getByText('97').waitFor();
});

test('Favorites reflects a pending removal of the last photo and restores it after a rejected replay', async (t) => {
  const { page, button, tap } = await library(t, { favorites: ['a'], offline: true, failures: { a: 'forbidden' } });
  await tap('Library');
  await tap('Favorites');
  await tap('a.jpg');
  await tap('Favorite');
  await page.getByText('No photos to show.').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await tap('Back');
  await button('Favorites').getByText('0', { exact: true }).waitFor();
  await page.reload();
  await tap('Library');
  await button('Favorites').getByText('0', { exact: true }).waitFor();
  await tap('Favorites');
  await page.getByText('No photos to show.').waitFor();
  await page.evaluate(() => {
    window.online = true;
    window.dispatchEvent(new Event('online'));
  });
  await button('a.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [['photos', 'a', false]]);
  await tap('Back');
  await button('Favorites').getByText('1', { exact: true }).waitFor();
});

test('Available offline keeps album pins, drops the last individual pin and survives offline restart', async (t) => {
  const { page, button, tap } = await library(t, {
    names: ['a', 'b', 'preview'],
    pins: ['a', 'b'],
    albumPins: ['a'],
    offline: true,
  });
  await tap('Library');
  await button('Available offline').getByText('2', { exact: true }).waitFor();
  await tap('Available offline');
  for (const id of ['a', 'b']) {
    await tap(id + '.jpg');
    await tap('More');
    await tap('Unpin offline photo');
    await tap('Close');
  }
  await button('b.jpg').waitFor({ state: 'hidden' });
  await button('a.jpg').waitFor();
  await page.reload();
  await tap('Library');
  await button('Available offline').getByText('1', { exact: true }).waitFor();
  await tap('Available offline');
  await button('a.jpg').waitFor();
  assert.equal(await button('preview.jpg').count(), 0);
});

test('Favorites and offline photos stay scoped after restart, then replay into the original account', async (t) => {
  const { page, button, tap } = await library(t, { pins: ['a'], offline: true });
  await tap('a.jpg');
  await tap('Favorite');
  await button('Undo').waitFor();
  await page.evaluate(() => sessionStorage.setItem('scope', 'other'));
  await page.reload();
  await tap('Library');
  for (const name of ['Favorites', 'Available offline']) {
    await button(name).getByText('0', { exact: true }).waitFor();
    await tap(name);
    await page.getByText('No photos to show.').waitFor();
    await tap('Back');
  }
  await page.evaluate(() => sessionStorage.removeItem('scope'));
  await page.reload();
  await tap('Library');
  await button('Favorites').getByText('1', { exact: true }).waitFor();
  await tap('Favorites');
  await button('a.jpg').waitFor();
  await page.evaluate(() => {
    window.online = true;
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(() => window.writes.length === 1);
  await tap('a.jpg');
  await page.getByRole('button', { name: 'Favorite', pressed: true, exact: true }).waitFor();
  await tap('Favorite');
  await page.getByText('No photos to show.').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await tap('Back');
  await button('Favorites').getByText('0', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [
    ['photos', 'a', true],
    ['photos', 'a', false],
  ]);
});

test('removing a favorite opens the next photo, falls back to the previous photo, then closes', async (t) => {
  const { page, tap } = await library(t, { names: ['a', 'b', 'c'], favorites: ['a', 'b', 'c'], offline: true });
  await tap('Library');
  await tap('Favorites');
  await page.locator('[data-remote]:visible').first().waitFor();
  const order = await page.locator('[data-remote]:visible').evaluateAll((nodes) => nodes.map((n) => n.dataset.remote));
  assert.equal(order.length, 3);
  await tap(order[1] + '.jpg');
  for (const id of [order[2], order[0]]) {
    await tap('Favorite');
    await page.getByRole('dialog', { name: id + '.jpg' }).waitFor();
  }
  await tap('Favorite');
  await page.getByText('No photos to show.').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
});

test('archive confirms only the currently open stack copy and cancellation leaves both untouched', async (t) => {
  const { page, button, tap } = await library(t, { names: ['cover', 'original'], stack: true });
  await tap('cover.jpg');
  await tap('More');
  await tap('Archive');
  const dialog = page.getByRole('dialog', { name: 'Archive', exact: true });
  await dialog.getByText('cover.jpg · Immich').waitFor();
  await tap('Cancel');
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await tap('More');
  await tap('Archive');
  await dialog.getByRole('button', { name: 'Archive', exact: true }).tap();
  await button('Undo').waitFor();
  await button('original.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [['photos', 'cover', true]]);
});

test('an offline archive already applied by another client needs no new write', async (t) => {
  const { page, button, tap } = await library(t, { offline: true, catalog: true });
  await tap('a.jpg');
  await tap('More');
  await tap('Archive');
  await button('Undo').waitFor();
  await page.evaluate(() => {
    window.archivedElsewhere = true;
    window.online = true;
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(() => window.archiveCheck);
  await tap('Library');
  await tap('Archive');
  await button('a.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.archiveCheck), ['photos', 'a', 'a'.repeat(40)]);
  assert.deepEqual(await page.evaluate(() => window.writes), []);
});
