const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { longPress, center } = require('./selectionGesture.cjs');

function installBackend({ local, paged, many, language = 'en' }) {
  const items = ['a', 'b', 'c'].map((id) => ({
    id,
    originalFileName: id + '.jpg',
    fileCreatedAt: '2026-01-01T10:00:00Z',
    version: '1',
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
  const favorites = new Set(JSON.parse(localStorage.getItem('server') ?? '["a"]'));
  window.writes = [];
  window.ratingWrites = [];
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
          return { items: paged ? items.slice(0, 2) : items, scope: 'photos', more: !!paged, offline: false };
        case 'list_images_recursive':
          return local
            ? ['local', 'merged'].map((name) => ({ path: '/photos/' + name + '.jpg', modified: 1760000000 }))
            : [];
        case 'mobile_gallery_checksums':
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

test('selection skips local-only and ambiguous matches, targets the stack cover and leaves local upload available', async (t) => {
  const { page, button } = await openLibrary(t, { local: true });
  await button('merged.jpg').waitFor();
  await button('cover.jpg').waitFor();
  await longPress(page, button('a.jpg'));
  await button('Select All').tap();
  await button('Favorite').tap();
  await button('Favorite', true).waitFor();
  assert.deepEqual(await page.evaluate(() => window.writes), [['photos', 'cover', true]]);
  await button('Back').tap();
  await button('Select items').tap();
  await button('local.jpg').tap();
  await button('merged.jpg').tap();
  assert.ok(await button('Upload originals to Immich · 2').isEnabled());
  assert.equal(await button('Favorite').count(), 0);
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
