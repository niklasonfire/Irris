const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { longPress, center } = require('./selectionGesture.cjs');

function installBackend({ local, paged, many, late, plan, language = 'en' }) {
  const items = ['a', 'b', 'c'].map((id) => ({
    id,
    originalFileName: id + '.jpg',
    fileCreatedAt: '2026-01-01T10:00:00Z',
    version: '1',
    archived: false,
  }));
  if (many) {
    for (let i = 4; i <= 90; i++)
      items.push({
        ...items[0],
        id: String(i),
        originalFileName: i + '.jpg',
        fileCreatedAt: '2025-12-31T12:00:00Z',
      });
  }
  if (local) {
    items[1].checksum = 'b'.repeat(40);
    items.push({ ...items[1], id: 'duplicate' });
  }
  if (late) items[1].checksum = 'b'.repeat(40);
  if(plan) {
    for(const item of items) item.checksum=item.id.repeat(40);
    items.push({...items[0],id:'forest',checksum:'f'.repeat(40),originalFileName:'forest.jpg'});
  }
  const favorites = new Set(JSON.parse(localStorage.getItem('server') ?? '["a"]'));
  window.writes = [];
  window.ratingWrites = [];
  window.uploads = [];
  window.pinned = [];
  window.archived = [];
  const ratings = JSON.parse(localStorage.getItem('ratings') ?? '{}');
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
          if(plan) return {scope:'photos',sessionId:'client',items,offline:false,more:false};
          return { items: paged ? items.slice(0, 2) : items, scope: 'photos', more: !!paged, offline: false };
        case 'mobile_immich_matches':
          return {complete:true,preferences:window.preferred,copies:[
            ...items.map(item=>({...item,owned:item.id!=='c',state:'timeline'})),
            {...items.at(-1),id:'copy',owned:true,state:'timeline',originalFileName:'woods.jpg',albums:['Travel']},
          ]};
        case 'mobile_immich_preference':
          window.preferred={[args.checksum]:args.assetId};
          return;
        case 'list_images_recursive':
          if(plan) return ['one','two'].map(name=>({path:'/photos/'+name+'.jpg',modified:100}));
          if (late) return [{path:'/photos/late.jpg',modified:100}];
          return local
            ? ['local', 'merged'].map((name) => ({ path: '/photos/' + name + '.jpg', modified: 1760000000 }))
            : [];
        case 'mobile_gallery_checksums':
          if(plan) return {'/photos/one.jpg':'d'.repeat(40),'/photos/two.jpg':'e'.repeat(40)};
          if (late) return new Promise(resolve=>{window.finishMatch=()=>resolve({'/photos/late.jpg':'b'.repeat(40)});});
          return { '/photos/local.jpg': 'd'.repeat(40), '/photos/merged.jpg': 'b'.repeat(40) };
        case 'mobile_immich_stacks':
          return local
            ? [{ cover: { ...items[2], id: 'cover', originalFileName: 'cover.jpg' }, members: ['cover', 'c'] }]
            : [];
        case 'mobile_immich_months':
          return paged ? ['2026-01', '2025-12'] : [];
        case 'mobile_immich_albums':
          return [{ id: 'travel', albumName: 'Travel', assetCount: 2 }];
        case 'mobile_immich_page':
          if (paged && args.page === 2)
            return new Promise((resolve) => {
              window.append = () =>
                resolve({ items: [{ ...items[1], originalFileName: 'renamed.jpg' }, items[2]], more: false });
            });
          return {
            items: args.albumId === 'travel' || args.search?.value === 'lake' ? items.slice(1) : [],
            more: false,
          };
        case 'mobile_immich_rating': {
          const { scope, assetId, rating } = args;
          if (assetId === window.foreign) throw 'not-owned';
          if (rating !== undefined) {
            window.ratingWrites.push([scope, assetId, rating]);
            if (assetId === window.ratingFailure) throw 'changed';
            ratings[assetId] = rating;
            localStorage.setItem('ratings', JSON.stringify(ratings));
          }
          return ratings[assetId] ?? 0;
        }
        case 'mobile_immich_favorite': {
          const { scope, assetId, favorite } = args;
          if (assetId === window.denied) throw 'not-owned';
          if (favorite !== undefined) {
            window.writes.push([scope, assetId, favorite]);
            if (assetId === window.failed) throw 'changed';
            if (favorite) favorites.add(assetId);
            else favorites.delete(assetId);
            localStorage.setItem('server', JSON.stringify([...favorites]));
          }
          return favorites.has(assetId);
        }
        case 'mobile_immich_archive':
          window.archived.push(args.assetId);
          return args.archived;
        case 'mobile_immich_pin_status':
          return window.pinned.includes(args.photo.id) ? [] : null;
        case 'mobile_immich_prepare_pin':
          return { sourceId: args.assetId, size: 1024 };
        case 'mobile_immich_open':
          window.pinned.push(args.selection.pin.id);
          return { assetId: args.selection.assetId };
        case 'mobile_immich_unpin':
          window.pinned = window.pinned.filter((id) => id !== args.assetId);
          return;
        case 'mobile_immich_transfer_wifi':
          return true;
        case 'mobile_immich_upload_original':
          window.uploads.push([args.scope, args.path]);
          return { photo: { ...items[0], id: 'uploaded' }, existing: false };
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

async function openLibrary(t, options = {}) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(installBackend, options);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name, pressed) => page.getByRole('button', { name, exact: true, pressed });
  return { page, button };
}

test('holding a photo starts selection under the finger and releasing keeps it selected', async (t) => {
  const { page, button } = await openLibrary(t);
  const start = await center(button('b.jpg'));
  await longPress(page, button('b.jpg'), async () => {
    assert.deepEqual(await center(button('b.jpg', true)), start);
  });
  await button('b.jpg', true).waitFor();
  assert.equal(await button('Select Immich photos').count(), 0);
  await button('a.jpg').tap();
  await page.getByText('2 selected').waitFor();
});

test('dragging selects across days, reverses and subtracts from an existing selection', async (t) => {
  const { page, button } = await openLibrary(t, { many: true });
  await longPress(page, button('a.jpg'));
  const picked = () =>
    page
      .getByRole('button', { pressed: true, name: /jpg$/ })
      .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  await longPress(page, button('c.jpg'), async (move) => {
    await move(await center(button('8.jpg')));
    await page.getByText('7 selected').waitFor();
    assert.deepEqual(await picked(), ['a.jpg', 'c.jpg', '4.jpg', '5.jpg', '6.jpg', '7.jpg', '8.jpg']);
    await move(await center(button('5.jpg')));
    await page.getByText('4 selected').waitFor();
    assert.deepEqual(await picked(), ['a.jpg', 'c.jpg', '4.jpg', '5.jpg']);
  });
  await longPress(page, button('5.jpg'), async (move) => {
    await move(await center(button('b.jpg')));
  });
  assert.deepEqual(await picked(), ['a.jpg']);
});

test('holding at an edge keeps extending the range past virtual rows until release', async (t) => {
  const { page, button } = await openLibrary(t, { many: true });
  await longPress(page, button('b.jpg'), async (move) => {
    await move({ x: 160, y: 585 });
    await button('42.jpg', true).waitFor();
    assert.equal(await button('b.jpg').count(), 0);
  });
  const count = page.getByRole('heading', { name: /selected/ });
  const afterRelease = await count.innerText();
  await page.waitForTimeout(300);
  assert.equal(await count.innerText(), afterRelease);
});

test('a stationary hold at the top scrolls back and restores the previous picks on focus loss', async (t) => {
  const { page, button } = await openLibrary(t, { many: true });
  await longPress(page, button('a.jpg'));
  const start = button('11.jpg');
  await start.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const { x, y, width } = await start.boundingBox();
  const session = await page.context().newCDPSession(page);
  await session.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: x + width / 2, y: y + 8 }],
  });
  await button('5.jpg', true).waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.getByText('1 selected').waitFor();
  await button('a.jpg', true).waitFor();
});

test('the lift position includes the last photo even without a final move event', async (t) => {
  const { page, button } = await openLibrary(t);
  const start = button('a.jpg');
  const end = await center(button('c.jpg'));
  // Chromium's touch driver always lifts at the previous move position.
  await start.evaluate(async (target, end) => {
    const point = (x, y) => new Touch({ target, identifier: 1, clientX: x, clientY: y });
    const { x, y, width, height } = target.getBoundingClientRect();
    target.dispatchEvent(
      new TouchEvent('touchstart', { bubbles: true, touches: [point(x + width / 2, y + height / 2)] }),
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [point(end.x, end.y)] }));
  }, end);
  await page.getByText('3 selected').waitFor();
});

test('the same row stays in place when selecting and going back in a scrolled gallery', async (t) => {
  const { page, button } = await openLibrary(t, { many: true });
  for (const id of ['9.jpg', '90.jpg']) {
    const tile = button(id);
    if (id === '90.jpg')
      await page
        .locator('div.touch-pan-y')
        .first()
        .evaluate((el) => (el.scrollTop = el.scrollHeight));
    await tile.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const start = await center(tile);
    await longPress(page, tile, async () => {
      assert.deepEqual(await center(button(id, true)), start);
    });
    assert.deepEqual(await center(button(id, true)), start);
    await button('Back').tap();
    // At the last row the trailing grid gap can be clipped by the restored navigation.
    assert.ok(Math.abs((await center(tile)).y - start.y) <= 2);
  }
});

test('Shift+Space starts selection on a focused photo and Space toggles it', async (t) => {
  const { page, button } = await openLibrary(t);
  await button('b.jpg').press('Shift+Space');
  await button('b.jpg', true).waitFor();
  await page.keyboard.press('Space');
  await button('b.jpg', false).waitFor();
});

test('pressing a selection button keeps the underlying photo visible', async (t) => {
  const { page, button } = await openLibrary(t);
  await longPress(page, button('b.jpg'));
  for (const selected of [false, true]) {
    const tile = button('a.jpg', selected);
    await tile.hover();
    await page.mouse.down();
    assert.equal(await tile.evaluate((node) => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
    await page.mouse.up();
    await button('a.jpg', !selected).waitFor();
  }
});

test('gallery shows mixed favorites, undoes only changed photos and restores the result after reload', async (t) => {
  const { page, button } = await openLibrary(t);
  await longPress(page, button('a.jpg'));
  await button('b.jpg').tap();
  await page.getByText('Mixed favorites').waitFor();
  assert.equal(await button('Favorite').getAttribute('aria-pressed'), 'mixed');
  await button('Favorite').tap();
  await button('Favorite', true).waitFor();
  await button('Undo').tap();
  await page.getByText('Mixed favorites').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [
    ['photos', 'b', true],
    ['photos', 'b', false],
  ]);
  await button('Favorite').tap();
  await button('Favorite', true).tap();
  await button('Favorite', false).waitFor();
  await page.reload();
  await button('a.jpg').tap();
  await button('Favorite', false).waitFor();
  await button('Close').tap();
  await button('b.jpg').tap();
  await button('Favorite', false).waitFor();
});

for (const entry of ['album', 'search']) {
  test(entry + ' selects only its results, then Back returns to the same photos', async (t) => {
    const { page, button } = await openLibrary(t);
    if (entry === 'album') {
      await button('Library').tap();
      await button('Travel').tap();
    } else {
      await button('Search').tap();
      await page.getByRole('searchbox').fill('lake');
      await page.getByRole('searchbox').press('Enter');
    }
    await longPress(page, button('b.jpg'));
    await button('Select All').tap();
    await button('Favorite', false).tap();
    await button('Favorite', true).waitFor();
    assert.deepEqual(await page.evaluate(() => window.writes.sort()), [
      ['photos', 'b', true],
      ['photos', 'c', true],
    ]);
    await page.evaluate(() => window.__handleAndroidBack());
    await button('b.jpg').tap();
    await button('Favorite', true).waitFor();
    await button('Close').tap();
    await longPress(page, button('b.jpg'));
    await button('Back').tap();
    await button('c.jpg').tap();
    await button('Favorite', true).waitFor();
  });
}

test('a partial failure names the photo and retries only the missing change', async (t) => {
  const { page, button } = await openLibrary(t);
  await page.evaluate(() => {
    window.failed = 'c';
  });
  await longPress(page, button('a.jpg'));
  await button('Select All').tap();
  await button('Favorite').tap();
  await page.getByRole('alert').filter({ hasText: 'c.jpg' }).waitFor();
  assert.equal(await button('Favorite').getAttribute('aria-pressed'), null);
  assert.ok(await button('Favorite').isDisabled());
  await page.evaluate(() => {
    window.failed = undefined;
  });
  await button('Retry').tap();
  await page.getByRole('alert').waitFor({ state: 'hidden' });
  await button('Favorite', true).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes.sort()), [
    ['photos', 'b', true],
    ['photos', 'c', true],
    ['photos', 'c', true],
  ]);
  await button('Undo').tap();
  await page.getByText('Mixed favorites').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes.slice(-2).sort()), [
    ['photos', 'b', false],
    ['photos', 'c', false],
  ]);
});

test('foreign photos stay untouched while eligible photos can still be changed', async (t) => {
  const { page, button } = await openLibrary(t);
  await page.evaluate(() => {
    window.denied = 'a';
  });
  await longPress(page, button('a.jpg'));
  await page.getByRole('alert').filter({ hasText: 'your own photos' }).waitFor();
  assert.ok(await button('Favorite').isDisabled());
  await button('b.jpg').tap();
  await button('Favorite', false).tap();
  await button('Change only Immich photos').tap();
  await button('Favorite', true).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [['photos', 'b', true]]);
  await page.getByRole('alert').filter({ hasText: 'a.jpg' }).waitFor();
  await button('Undo').tap();
  await button('Favorite', false).waitFor();
});

test('selection cannot overwrite unknown offline favorites', async (t) => {
  const { page, button } = await openLibrary(t);
  await button('a.jpg').waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.getByRole('status').filter({ hasText: 'Offline' }).waitFor();
  await longPress(page, button('a.jpg'));
  await button('Select All').tap();
  assert.ok(await button('Favorite').isDisabled());
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.writes), []);
});

test('a range starts locally, crosses a date and a stack, and restores the ambiguous tile on reversal', async (t) => {
  const { page, button } = await openLibrary(t, { local: true });
  await button('merged.jpg').waitFor();
  await button('cover.jpg').waitFor();
  await longPress(page, button('local.jpg'), async (move) => {
    await button('local.jpg', true).waitFor();
    await move(await center(button('merged.jpg')));
    await page.getByText('3 selected').waitFor();
    await move(await center(button('cover.jpg')));
    await page.getByText('2 selected').waitFor();
    await button('merged.jpg', false).waitFor();
  });
  assert.equal(await button('Select items').count(), 0);
  await button('Select All').tap();
  await page.getByText('4 selected').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await page.getByRole('navigation').waitFor();
});

test('favorite only writes confirmed Immich targets after a mixed selection is confirmed', async (t) => {
  const { page, button } = await openLibrary(t, { local: true });
  await button('merged.jpg').waitFor();
  await button('cover.jpg').waitFor();
  await longPress(page, button('local.jpg'));
  await button('Select All').tap();
  await button('Favorite').tap();
  const confirm = page.getByRole('dialog');
  await confirm.getByText('2 in Immich', { exact: true }).waitFor();
  await confirm.getByText('cover.jpg').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await page.getByText('4 selected').waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await button('Favorite').tap();
  await button('Change only Immich photos').tap();
  await button('Favorite', true).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [['photos', 'cover', true]]);
  await button('Rate').tap();
  const rating = page.getByRole('dialog', { name: 'Rate', exact: true });
  await rating.getByText('2 of 4 photos', { exact: true }).waitFor();
  await rating.getByRole('heading', { name: 'Selected · 2' }).waitFor();
  await rating.getByRole('heading', { name: 'Skipped · 2' }).waitFor();
  assert.ok(await button('Rate 2 photos').isDisabled());
  await button('3 Stars').tap();
  await button('3 Stars', true).waitFor();
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), []);
  await button('Rate 2 photos').tap();
  await button('Rate', true).waitFor();
  assert.deepEqual(await page.evaluate(() => window.uploads), []);
  assert.deepEqual(await page.evaluate(() => window.ratingWrites.sort()), [
    ['photos', 'a', 3],
    ['photos', 'cover', 3],
  ]);
});

test('More offers tools on local photos and uploads only confirmed, unmatched originals', async (t) => {
  const { page, button } = await openLibrary(t, { local: true });
  await button('merged.jpg').waitFor();
  await longPress(page, button('local.jpg'));
  await button('Favorite').tap();
  await page.getByRole('dialog', { name: 'Only on device' }).waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Select All').tap();
  await button('More').tap();
  await button('Create Collage').waitFor();
  await button('Merge').tap();
  const confirm = page.getByRole('dialog');
  await confirm.getByText('2 available on device').waitFor();
  await button('Merge').tap();
  await button('Merge to HDR').waitFor();
  await button('Stitch Panorama').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await page.getByText('4 selected').waitFor();
  await button('More').tap();
  await button('Upload originals').tap();
  await confirm.getByText('1 from device to Immich').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  assert.deepEqual(await page.evaluate(() => window.uploads), []);
  await button('More').tap();
  await button('Upload originals').tap();
  await button('Upload originals').tap();
  await page.waitForFunction(() => window.uploads.length);
  assert.deepEqual(await page.evaluate(() => window.uploads), [['photos', '/photos/local.jpg']]);
  assert.deepEqual(await page.evaluate(() => window.writes), []);
});

test('archive names only the eligible Immich copies and keeps device photos', async (t) => {
  const { page, button } = await openLibrary(t, { local: true });
  await button('merged.jpg').waitFor();
  await longPress(page, button('local.jpg'));
  await button('Select All').tap();
  await button('More').tap();
  await button('Archive').tap();
  const confirm = page.getByRole('dialog');
  await confirm.getByText('2 in Immich', { exact: true }).waitFor();
  await confirm.getByText('cover.jpg').waitFor();
  await confirm.getByText('a.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.archived), []);
  await button('Archive').tap();
  await page.waitForFunction(() => window.archived.length === 2);
  assert.deepEqual(await page.evaluate(() => window.archived.sort()), ['a', 'cover']);
  await button('local.jpg').waitFor();
  await button('merged.jpg').waitFor();
});

test('pinning a mixed selection confirms the Immich subset and can be reversed', async (t) => {
  const { page, button } = await openLibrary(t, { local: true });
  await button('merged.jpg').waitFor();
  await longPress(page, button('local.jpg'));
  await button('Select All').tap();
  await button('More').tap();
  await button('Make available offline').tap();
  await page.getByText('2 in Immich · 2 unchanged').waitFor();
  assert.deepEqual(await page.evaluate(() => window.pinned), []);
  await button('Make available offline').tap();
  await page.waitForFunction(() => window.pinned.length === 2);
  assert.deepEqual(await page.evaluate(() => window.pinned.sort()), ['a', 'cover']);
  await button('More').tap();
  await button('Unpin offline photo').tap();
  await button('Unpin offline photo').tap();
  await page.waitForFunction(() => !window.pinned.length);
});

test('only unmatched photos show the device marker and More names the selected photo', async (t) => {
  const { page, button } = await openLibrary(t, { local: true });
  await button('merged.jpg').waitFor();
  await button('local.jpg').waitFor();
  assert.equal(await page.getByRole('img', { name: 'Only on device' }).count(), 1);
  await longPress(page, button('local.jpg'));
  await button('More').tap();
  await button('Metadata').tap();
  const dialog = page.getByRole('dialog', { name: 'Metadata' });
  await dialog.getByText('local.jpg').waitFor();
  await dialog.getByText('Only on device').waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await button('local.jpg', true).waitFor();
});

test('a later page can rename a selected photo without changing its target', async (t) => {
  const { page, button } = await openLibrary(t, { paged: true });
  await longPress(page, button('b.jpg'));
  assert.equal(await page.getByRole('slider').count(), 0);
  await page.waitForFunction(() => window.append);
  await page.evaluate(() => window.append());
  await button('renamed.jpg', true).waitFor();
  await button('c.jpg', false).tap();
  await button('Favorite', false).tap();
  await button('Favorite', true).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes.sort()), [
    ['photos', 'b', true],
    ['photos', 'c', true],
  ]);
});

for (const bottom of [24, 48]) {
  test('selection at 320px with 125% German text and ' + bottom + 'px Android navigation', async (t) => {
    const { page, button } = await openLibrary(t, { language: 'de' });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom } });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '125%';
    });
    for (const entry of ['gallery', 'album', 'search']) {
      if (entry === 'album') {
        await button('Bibliothek').tap();
        await button('Travel').tap();
      } else if (entry === 'search') {
        await button('Suche').tap();
        await page.getByRole('searchbox').fill('lake');
        await page.getByRole('searchbox').press('Enter');
      }
      await longPress(page, button(entry === 'gallery' ? 'a.jpg' : 'c.jpg'));
      await button('b.jpg').tap();
      await page.getByText('Gemischter Favoritenstatus').waitFor();
      const count = page.getByRole('heading', { name: '2 ausgewählt' });
      assert.ok(await count.evaluate((el) => el.scrollWidth <= el.clientWidth));
      const favorite = button('Favorit');
      const bar = await favorite.locator('..').boundingBox();
      assert.equal(bar.y + bar.height, 640 - bottom);
      assert.ok(bar.height >= 56);
      assert.equal(await page.getByRole('navigation').count(), 0);
      for (const element of await page.getByRole('button').all()) {
        const bounds = await element.boundingBox();
        assert.ok(bounds.width >= 48 && bounds.height >= 48);
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320.01);
        assert.ok(bounds.y >= 24 && bounds.y + bounds.height <= 640 - bottom);
      }
      if (entry === 'gallery') {
        await favorite.tap();
        await button('Favorit', true).waitFor();
        assert.deepEqual(await favorite.locator('..').boundingBox(), bar);
      }
      await button('Zurück').tap();
    }
  });
}

for (const entry of ['album', 'search']) {
  test(entry + ' rates a mixed selection, restores individual ratings and rejects only its results', async (t) => {
    const { page, button } = await openLibrary(t);
    await page.evaluate(() => localStorage.setItem('ratings', JSON.stringify({ a: 2, b: -1, c: 4 })));
    await page.reload();
    if (entry === 'album') {
      await button('Library').tap();
      await button('Travel').tap();
    } else {
      await button('Search').tap();
      await page.getByRole('searchbox').fill('lake');
      await page.getByRole('searchbox').press('Enter');
    }
    await longPress(page, button('b.jpg'));
    await button('Select All').tap();
    await page.getByText('Mixed ratings').waitFor();
    assert.equal(await button('Reject').getAttribute('aria-pressed'), 'mixed');
    await button('Rate').tap();
    await button('3 Stars').tap();
    await button('Rate', true).waitFor();
    await button('Undo').tap();
    await page.getByText('Mixed ratings').waitFor();
    await button('Reject').tap();
    await button('Reject', true).waitFor();
    assert.deepEqual(await page.evaluate(() => window.ratingWrites), [
      ['photos', 'b', 3],
      ['photos', 'c', 3],
      ['photos', 'b', -1],
      ['photos', 'c', 4],
      ['photos', 'c', -1],
    ]);
    await page.reload();
    await button('c.jpg').tap();
    await page.getByRole('img', { name: 'Rejected' }).waitFor();
    await button('Close').tap();
    await button('a.jpg').tap();
    await page.getByRole('img', { name: '2 Stars' }).waitFor();
  });
}

test('gallery skips foreign ratings, retries only a failed write and undoes the successes together', async (t) => {
  const { page, button } = await openLibrary(t);
  await page.evaluate(() => {
    window.foreign = 'a';
    window.ratingFailure = 'c';
  });
  await longPress(page, button('a.jpg'));
  await button('Select All').tap();
  await page.getByRole('alert').filter({ hasText: 'a.jpg' }).waitFor();
  await button('Reject').tap();
  await button('Change only Immich photos').tap();
  await page.getByRole('alert').filter({ hasText: 'c.jpg' }).waitFor();
  await page.evaluate(() => {
    window.ratingFailure = undefined;
  });
  await button('Retry').tap();
  await button('Reject', true).waitFor();
  await button('Undo').tap();
  await button('Reject', false).waitFor();
  await page.waitForFunction(() => window.ratingWrites.length === 5);
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), [
    ['photos', 'b', -1],
    ['photos', 'c', -1],
    ['photos', 'c', -1],
    ['photos', 'b', 0],
    ['photos', 'c', 0],
  ]);
});

test('a late import match preserves the second tile as range anchor when reversing from eight to five', async (t) => {
  const { page, button }=await openLibrary(t,{many:true,late:true});
  await page.waitForFunction(()=>window.finishMatch);
  await longPress(page,button('b.jpg'),async(move)=>{
    await move(await center(button('8.jpg',false)));
    await button('8.jpg',true).waitFor();
    await page.evaluate(()=>window.finishMatch());
    await button('late.jpg',true).waitFor();
    await move(await center(button('5.jpg',true)));
    await button('6.jpg',false).waitFor();
  });
  await button('Favorite',false).tap();
  await button('Favorite',true).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.writes.map(row=>row[1]).sort()),['4','5','b','c']);
  await page.evaluate(()=>window.__handleAndroidBack());
  await button('late.jpg').waitFor();
});

test('mixed rating returns from a copy choice, cancels and writes the confirmed subset only',async(t)=>{
  const {page,button}=await openLibrary(t,{plan:true});
  await button('one.jpg').waitFor();
  await longPress(page,button('a.jpg'));
  await button('Select All').tap();
  await button('Rate').tap();
  await button('Rate 2 photos').waitFor();
  await button('Choose a copy').tap();
  await page.getByRole('button',{name:/Travel.*woods.jpg/}).tap();
  await button('Use this copy').tap();
  await button('Rate 3 photos').waitFor();
  await button('4 Stars').tap();
  await page.evaluate(()=>window.__handleAndroidBack());
  assert.deepEqual(await page.evaluate(()=>window.ratingWrites),[]);
  await button('Rate').tap();
  await button('4 Stars').tap();
  await button('Rate 3 photos').tap();
  await page.waitForFunction(()=>window.ratingWrites.length===3);
  assert.deepEqual(await page.evaluate(()=>window.ratingWrites.sort()),[['photos','a',4],['photos','b',4],['photos','copy',4]]);
  assert.deepEqual(await page.evaluate(()=>window.uploads),[]);
});

test('mixed rating asks again when a copy becomes read-only before confirmation', async (t) => {
  const { page, button } = await openLibrary(t, { plan: true });
  await button('one.jpg').waitFor();
  await longPress(page, button('a.jpg'));
  await button('Select All').tap();
  await button('Rate').tap();
  await button('Rate 2 photos').waitFor();
  await button('4 Stars').tap();
  await page.evaluate(() => (window.foreign = 'b'));
  await button('Rate 2 photos').tap();
  await button('Rate 1 photo').waitFor();
  await page.getByRole('dialog').getByRole('alert').waitFor();
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), []);
  await button('Rate 1 photo').tap();
  await page.waitForFunction(() => window.ratingWrites.length === 1);
  assert.deepEqual(await page.evaluate(() => window.ratingWrites), [['photos', 'a', 4]]);
  assert.deepEqual(await page.evaluate(() => window.uploads), []);
});
