const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');

function installBackend(mode) {
  window.connections = 0;
  const serverUrl = 'https://immich.example.org';
  const items = Array.from({ length: 48 }, (_, index) => ({
    id: String(index),
    originalFileName: 'cached-' + index + '.jpg',
    fileCreatedAt: '2026-01-01T10:00:00Z',
    width: 100,
    height: 75,
    version: '1',
    thumbhash: null,
  }));
  const cached = {
    serverUrl,
    items: mode === 'empty' ? [] : items,
    scope: 'first',
    more: false,
    userName: 'First',
    version: '1',
    offline: true,
  };
  const canvas = document.createElement('canvas');
  const thumbnail = new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
  let callback = 0;
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++callback,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_immich_profile':
          return localStorage.getItem('signedOut') ? null : { serverUrl, cached };
        case 'mobile_immich_logout':
          localStorage.setItem('signedOut', 'true');
          return;
        case 'list_images_recursive':
          return [{ path: '/photos/local.jpg', modified: 1794067200 }];
        case 'mobile_immich_features':
          return { passwordLogin: true, oauth: false };
        case 'mobile_immich_connect':
          window.connections++;
          if (args.email === 'other@example.org' && args.password === ' other-account ')
            return {
              ...cached,
              offline: false,
              scope: 'second',
              items: [{ ...items[0], originalFileName: 'second.jpg' }],
            };
          const reachable = window.reachable ?? mode !== 'offline';
          return new Promise((resolve) => {
            window.finishConnect = () =>
              resolve(
                mode === 'expired' ? { ...cached, connectionError: 'unauthorized' } : !reachable
                  ? cached
                  : {
                      ...cached,
                      offline: false,
                      items: [{ ...items[0], id: 'new', originalFileName: 'new.jpg' }, ...items],
                    },
              );
          });
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'load_settings':
          return { language: mode === 'german' ? 'de' : 'en' };
        case 'mobile_immich_thumbnail':
          return thumbnail;
        default:
          return [];
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

function buttons(page) {
  return (name) => page.getByRole('button', { name, exact: true });
}

async function openMenuPage(page, title) {
  await buttons(page)('Menu').tap();
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: title, exact: true }).tap();
}

async function start(t, mode) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 720 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(8000);
  await page.addInitScript(installBackend, mode);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.waitForFunction(() => !!window.finishConnect);
  return page;
}

test('cached photos scroll and open before the server replies', async (t) => {
  const page = await start(t, 'delayed');
  const photo = page.getByRole('button', { name: 'cached-15.jpg' });
  await photo.click();
  await page.getByAltText('cached-15.jpg').evaluate((image) => image.decode());
  await page.evaluate(() => window.__handleAndroidBack());
  await page.evaluate(() => window.finishConnect());
  await page.getByRole('button', { name: 'new.jpg' }).waitFor({ state: 'attached' });
  assert.equal(await photo.count(), 1);
});

test('About Irris identifies the installed build and its pinned RapidRAW source', async (t) => {
  const page = await start(t, 'offline');
  await page.evaluate(() => window.finishConnect());
  await openMenuPage(page, 'About Irris');
  const version =
    process.env.IRRIS_UNSIGNED_RELEASE === 'true'
      ? process.env.IRRIS_VERSION_NAME
      : require('../../src-tauri/tauri.conf.json').version;
  const revision = execFileSync('git', ['rev-parse', ':vendor/rapidraw'], { encoding: 'utf8' }).slice(0, 8);
  const core = require('../../vendor/rapidraw/src-tauri/tauri.conf.json').version;
  const info = page.getByRole('heading', { name: 'Irris', level: 2 }).locator('..');
  await info.getByText('Version ' + version, { exact: true }).waitFor();
  await info.getByText(`RapidRAW ${core} · ${revision}`, { exact: true }).waitFor();
  await buttons(page)('Preview').click();
  assert.ok(await info.getByText('Version ' + version, { exact: true }).isVisible());
});

test('offline startup keeps the saved photos and local imports', async (t) => {
  const page = await start(t, 'offline');
  await page.evaluate(() => window.finishConnect());
  await page.getByRole('button', { name: 'cached-0.jpg' }).waitFor();
  await page.getByRole('button', { name: 'local.jpg' }).waitFor();
});

test('empty cache leaves imports usable until the first response', async (t) => {
  const page = await start(t, 'empty');
  await page.getByRole('button', { name: 'local.jpg' }).waitFor();
  await page.evaluate(() => window.finishConnect());
  await page.getByRole('button', { name: 'new.jpg' }).waitFor();
});

test('switching accounts and signing out remove the previous account from Photos', async (t) => {
  const page = await start(t, 'offline');
  const button = buttons(page);
  await page.evaluate(() => window.finishConnect());
  await button('cached-0.jpg').waitFor();
  await openMenuPage(page, 'Settings');
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  await button('Switch account').click();
  await button('Continue').click();
  await page.getByLabel('Email').fill('other@example.org');
  await page.getByLabel('Password').fill(' other-account ');
  await button('Sign in').click();
  await button('second.jpg').waitFor();
  assert.equal(await button('cached-0.jpg').count(), 0);
  await openMenuPage(page, 'Settings');
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  await button('Log Out').click();
  await button('local.jpg').waitFor();
  assert.equal(await button('second.jpg').count(), 0);
  await page.reload();
  await button('local.jpg').waitFor();
  assert.equal(await button('cached-0.jpg').count(), 0);
});

test('online connection indexes older pages without scrolling and retries on resume', async (t) => {
  const page = await start(t, 'delayed');
  await page.evaluate(() => {
    const backend = window.__TAURI_INTERNALS__;
    const invoke = backend.invoke;
    window.scans = [];
    backend.invoke = async (command, args) => {
      if (command === 'mobile_immich_scan') {
        window.scans.push([args.scope, args.retry]);
        if (window.scans.length === 2) throw 'offline';
        return window.scans.length < 4;
      }
      if (command === 'mobile_immich_months' && window.scans.length === 4) return ['2026-01', '2020-01'];
      if (command === 'mobile_immich_page' && window.scans.length === 4) {
        return {
          items: [{ id: 'revised', originalFileName: 'revised.jpg', fileCreatedAt: '2026-01-02T00:00:00Z' }],
          more: false,
        };
      }
      return invoke(command, args);
    };
    window.finishConnect();
  });
  await page.waitForFunction(() => window.scans.length === 2);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
    window.finishConnect();
  });
  await page.waitForFunction(() => window.scans.length >= 4);
  assert.deepEqual(
    await page.evaluate(() => window.scans),
    [false, false, true, false].map((retry) => ['first', retry]),
  );
  await page.getByRole('slider').waitFor();
  await page.getByRole('button', { name: 'revised.jpg' }).waitFor();
});

test('early network events coalesce into one follow-up when the saved connection is still pending', async (t) => {
  const page = await start(t, 'offline');
  await page.evaluate(() => {
    window.reachable = true;
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('irris-network'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await page.evaluate(() => window.connections), 1);
  await page.evaluate(() => window.finishConnect());
  await page.waitForFunction(() => window.connections === 2, null, { timeout: 1000 });
  await page.evaluate(() => window.finishConnect());
  await page.getByRole('button', { name: 'new.jpg' }).waitFor();
});

test('switching account or signing out supersedes a pending automatic connection', async (t) => {
  const page = await start(t, 'delayed');
  const button = buttons(page);
  await openMenuPage(page, 'Settings');
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  await button('Switch account').click();
  await button('Continue').click();
  await page.getByLabel('Email').fill('other@example.org');
  await page.getByLabel('Password').fill(' other-account ');
  await button('Sign in').click();
  await button('second.jpg').waitFor();
  await page.evaluate(() => window.finishConnect());
  await openMenuPage(page, 'Settings');
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForFunction(() => window.connections === 3);
  await button('Log Out').click();
  await button('local.jpg').waitFor();
  await page.evaluate(() => window.finishConnect());
  await openMenuPage(page, 'Settings');
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  assert.equal(await button('Log Out').count(), 0);
  assert.equal(await button('new.jpg').count(), 0);
});

test('the open album photo survives a network loss and Android network change', async (t) => {
  const page = await start(t, 'delayed');
  await page.evaluate(() => {
    const backend = window.__TAURI_INTERNALS__;
    const invoke = backend.invoke;
    backend.invoke = async (command, args) => {
      if (command === 'mobile_immich_albums') return [{ id: 'travel', albumName: 'Travel', assetCount: 1 }];
      if (command === 'mobile_immich_page' && args.albumId)
        return { items: [{ id: 'mountain', originalFileName: 'mountain.jpg', version: '1' }], more: false };
      if (command === 'mobile_immich_pin_status') return null;
      return invoke(command, args);
    };
    window.finishConnect();
  });
  const button = buttons(page);
  await button('Library').click();
  await button('Travel').click();
  await button('mountain.jpg').click();
  const dialog = page.getByRole('dialog', { name: 'mountain.jpg' });
  await dialog.getByAltText('mountain.jpg').evaluate((img) => img.decode());
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  const status = dialog.getByRole('status').filter({ hasText: 'Offline' });
  await status.waitFor({ timeout: 1000 });
  await page.evaluate(() => {
    window.dispatchEvent(new Event('irris-network'));
    window.finishConnect();
  });
  await status.waitFor({ state: 'detached' });
  await dialog.getByAltText('mountain.jpg').evaluate((img) => img.decode());
});

test('a failed index scan resumes without an online event while cached photos stay available', async (t) => {
  const page = await start(t, 'delayed');
  await page.evaluate(() => {
    const backend = window.__TAURI_INTERNALS__;
    const invoke = backend.invoke;
    backend.invoke = async (command, args) => {
      if (command === 'mobile_immich_scan') {
        if (window.connections === 1) throw 'offline';
        return false;
      }
      if (command === 'mobile_immich_months' && window.connections === 2) return ['2026-01', '2020-01'];
      return invoke(command, args);
    };
    window.finishConnect();
  });
  await page.getByRole('button', { name: 'cached-1.jpg' }).waitFor();
  await page.waitForFunction(() => window.connections === 2, null, { timeout: 3500 });
  await page.evaluate(() => window.finishConnect());
  await page.getByRole('slider').waitFor();
});

test('the album list and its empty offline page recover after separate outages', async (t) => {
  const page = await start(t, 'delayed');
  await page.evaluate(() => {
    const backend = window.__TAURI_INTERNALS__;
    const invoke = backend.invoke;
    backend.invoke = async (command, args) => {
      if (command === 'mobile_immich_albums') {
        if (window.connections === 1) throw 'offline';
        return [{ id: 'travel', albumName: 'Travel', assetCount: 1 }];
      }
      if (command === 'mobile_immich_page' && args.albumId) {
        if (args.page !== 1) return { items: [], more: false };
        if (window.connections >= 3)
          return { items: [{ id: 'lake', originalFileName: 'lake.jpg', version: '1' }], more: false };
        if (window.failedPage) return { items: [], more: false };
        window.failedPage = true;
        throw 'offline';
      }
      return invoke(command, args);
    };
    window.finishConnect();
  });
  const button = buttons(page);
  await button('Library').click();
  async function recover() {
    await page.getByText('Offline', { exact: true }).filter({ visible: true }).waitFor({ timeout: 1000 });
    await page.evaluate(() => {
      window.dispatchEvent(new Event('irris-network'));
      window.finishConnect();
    });
  }
  await recover();
  await button('Travel').click();
  await recover();
  await button('lake.jpg').waitFor();
});

test('Fotos starts at the grid and device albums stay reachable at 320px with enlarged text', async (t) => {
  const page = await start(t, 'german');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '125%'));
  const button = buttons(page);
  await button('local.jpg').waitFor();
  assert.equal(await button('Gerätealben').count(), 0);
  await button('Bibliothek').tap();
  const all = button('Alle · Auf diesem Gerät');
  await all.tap();
  await page.getByRole('heading', { name: 'Auf diesem Gerät' }).waitFor();
  await page.evaluate(() => window.__handleAndroidBack());
  await all.waitFor();
  await button('Fotos').tap();
  await button('local.jpg').waitFor();
});

test('Render log places Close in the same touch target as the photo viewer', async (t) => {
  const page = await start(t, 'offline');
  const button = buttons(page);
  await button('cached-0.jpg').click();
  const close = button('Close');
  const viewer = await close.boundingBox();
  await close.click();
  await openMenuPage(page, 'Settings');
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  await button('Render log').click();
  assert.deepEqual(await close.boundingBox(), viewer);
  await page.evaluate(() => window.__handleAndroidBack());
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
});

test('Choose file remains legible while pressed', async (t) => {
  const page = await start(t, 'offline');
  await openMenuPage(page, 'Open photo');
  const action = buttons(page)('Choose file');
  await action.hover();
  await page.mouse.down();
  await action.evaluate((button) => Promise.all(button.getAnimations().map((animation) => animation.finished)));
  const contrast = await action.evaluate((el) => {
    // Convert CSS colors (including OKLCH) to sRGB before measuring contrast.
    const ctx = document.createElement('canvas').getContext('2d');
    const luminance = (color) => {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(el);
    const text = luminance(style.color);
    const background = luminance(style.backgroundColor);
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
  });
  assert.ok(contrast >= 4.5, 'pressed Choose file contrast: ' + contrast);
});

test('the folder picker gives visible press feedback', async (t) => {
  const page = await start(t, 'offline');
  await openMenuPage(page, 'Open photo');
  const folder = buttons(page)('Open photo from folder');
  const color = () => folder.evaluate((button) => getComputedStyle(button).backgroundColor);
  await folder.hover();
  const idle = await color();
  await page.mouse.down();
  await folder.evaluate((button) => Promise.all(button.getAnimations().map((animation) => animation.finished)));
  assert.notEqual(await color(), idle);
});

test('Library stays available after signing out without any Immich destinations', async (t) => {
  const page = await start(t, 'offline');
  await page.evaluate(() => localStorage.setItem('signedOut', 'true'));
  await page.reload();
  const button = buttons(page);
  await button('local.jpg').waitFor();
  await button('Library').tap();
  await page.getByRole('heading', { name: 'Library', exact: true }).waitFor();
  for (const name of ['Archive', 'Trash', 'All · Albums']) assert.equal(await button(name).count(), 0);
  await button('Photos').tap();
  await button('local.jpg').waitFor();
});

test('the menu and nested settings return to the same search result, then the original query', async (t) => {
  const page = await start(t, 'delayed');
  const button = buttons(page);
  await page.evaluate(() => {
    const backend = window.__TAURI_INTERNALS__;
    const invoke = backend.invoke;
    backend.invoke = (command, args) =>
      command === 'mobile_immich_page' && args.search
        ? Promise.resolve({ items: [{ id: 'sun', originalFileName: 'sun.jpg' }], more: false })
        : invoke(command, args);
    window.finishConnect();
  });
  await page.getByRole('navigation').getByRole('button', { name: 'Search' }).tap();
  const search = page.getByRole('searchbox');
  await search.fill('sunlight');
  await search.press('Enter');
  await button('sun.jpg').waitFor();
  const header = page.getByRole('heading', { level: 1 });
  assert.equal(await header.innerText(), 'sunlight');
  await button('Menu').tap();
  const menu = page.getByRole('dialog', { name: 'Menu' });
  await menu.getByText('First').waitFor();
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await back();
  await menu.waitFor({ state: 'hidden' });
  assert.equal(await header.innerText(), 'sunlight');
  await button('Menu').tap();
  await button('Settings').tap();
  await button('Menu').tap();
  await menu.getByRole('button', { name: 'About Irris' }).tap();
  await button('Back').tap();
  assert.equal(await header.innerText(), 'Settings');
  await back();
  await button('sun.jpg').waitFor();
  await button('Back').tap();
  assert.equal(await search.inputValue(), 'sunlight');
});

for (const bottom of [24, 48]) {
  test('the menu and scrolling header respect system bars with a ' + bottom + 'px inset', async (t) => {
    const page = await start(t, 'delayed');
    const button = buttons(page);
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom } });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.addStyleTag({ content: 'html { font-size: 125% !important }' });
    await page.evaluate(() => window.finishConnect());
    await button('new.jpg').waitFor();
    const header = page.getByRole('heading', { name: 'Photos', level: 1 });
    assert.equal(
      await header.evaluate((el) => getComputedStyle(el.closest('header').parentElement).scrollbarWidth),
      'none',
    );
    const tile = button('cached-9.jpg');
    const startY = (await tile.boundingBox()).y;
    const scroll = (distance) => page.mouse.wheel(0, distance);
    await page.mouse.move(160, 440);
    await scroll(310);
    await page.waitForFunction(() => document.querySelector('h1')?.getBoundingClientRect().bottom < 24);
    assert.ok(Math.abs((await tile.boundingBox()).y - startY + 310) < 1);
    await scroll(-80);
    await page.waitForFunction(() => document.querySelector('h1')?.getBoundingClientRect().top >= 24);
    await header.evaluate((el) => Promise.all(el.parentElement.getAnimations().map((animation) => animation.finished)));
    assert.ok(Math.abs((await tile.boundingBox()).y - startY + 230) < 1);
    const before = await tile.boundingBox();
    await button('Menu').tap();
    const menu = page.getByRole('dialog', { name: 'Menu' });
    await menu.evaluate((el) =>
      Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    );
    assert.equal(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    assert.ok((await button('Close').boundingBox()).y >= 24);
    await menu.getByRole('button', { name: 'About Irris' }).tap();
    await button('Back').tap();
    await header.waitFor();
    assert.deepEqual(await tile.boundingBox(), before);
    const nav = await page.getByRole('navigation').boundingBox();
    assert.ok(nav.y + nav.height <= 640 - bottom);
  });
}

test('expiry keeps offline photos and offers sign-in for the same account', async (t) => {
  const page = await start(t, 'expired');
  await page.evaluate(() => window.finishConnect());
  await buttons(page)('cached-0.jpg').waitFor();
  await openMenuPage(page, 'Settings');
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  await buttons(page)('Sign in again').tap();
  await page.getByLabel('Password').waitFor();
  assert.ok(await page.locator('input[type=url]').isDisabled());
  await page.evaluate(() => window.__handleAndroidBack());
  await page.evaluate(() => window.__handleAndroidBack());
  await buttons(page)('cached-0.jpg').waitFor();
});

test('OAuth-only and mixed servers allow cancelling and retrying an account switch', async (t) => {
  const page = await start(t, 'offline');
  const button = buttons(page);
  await page.evaluate(() => {
    window.finishConnect();
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke;
    window.oauthSessions = [];
    bridge.invoke = async (command,args) => {
      if(command==='mobile_immich_features')return {oauth:true,passwordLogin:!!window.mixed};
      if(command==='mobile_immich_oauth_start'){
        if(args.cancel)return;
        return new Promise(resolve=>window.returnToApp=resolve);
      }
      if(command==='mobile_immich_connect'&&args.oauthAttempt){
        window.oauthSessions.push(args);
        return invoke(command,{email:'other@example.org',password:' other-account '});
      }
      return invoke(command,args);
    };
  });
  await button('cached-0.jpg').waitFor();
  await openMenuPage(page,'Settings');
  await page.getByLabel('Immich',{exact:true}).filter({visible:true}).tap();
  await button('Switch account').click();
  await button('Continue').click();
  const signIn = button('Sign in with OAuth');
  await signIn.click();
  assert.equal(await page.getByLabel('Email').count(),0);
  await page.waitForFunction(()=>!!window.returnToApp);
  await button('Cancel').click();
  await page.evaluate(()=>{window.returnToApp(true);window.returnToApp=undefined;window.mixed=true;});
  await signIn.waitFor();
  assert.deepEqual(await page.evaluate(()=>window.oauthSessions),[]);
  await page.locator('input[type=url]').fill('https://second.example.org');
  await button('Continue').click();
  await page.getByLabel('Email').waitFor();
  await signIn.click();
  await page.waitForFunction(()=>!!window.returnToApp);
  await page.evaluate(()=>{window.returnToApp(true);window.returnToApp(true)});
  await button('second.jpg').waitFor();
  const sessions=await page.evaluate(()=>window.oauthSessions);
  assert.equal(sessions.length,1);
  assert.equal(sessions[0].serverUrl,'https://second.example.org');
  assert.equal(sessions[0].password,undefined);
});

test('photo info and account compare the same edits, cancel safely and restore the saved snapshot after restart', async (t) => {
  const page = await start(t, 'online');
  const button = buttons(page);
  await page.evaluate(() => {
    const backend = window.__TAURI_INTERNALS__;
    const invoke = backend.invoke;
    window.resolutions = [];
    backend.invoke = async (command, args) => {
      if (command === 'mobile_immich_projects') {
        return window.resolutions.length ? [] : [{
          assetId: '0',
          filename: 'cached-0.jpg',
          conflict: true,
          outputs: 0,
        }];
      }
      if (command === 'mobile_immich_compare') {
        return {
          token: 'revision1',
          path: '/first/0/cached-0.jpg',
          local: { adjustments: { exposure: 2 }, time: '2026-03-04T10:00:00Z' },
          remote: { adjustments: { exposure: -1 }, time: '2026-03-04T09:00:00Z' },
        };
      }
      if (command === 'mobile_check_resources') return null;
      if (command === 'generate_preview_for_path') return invoke('mobile_immich_thumbnail', {});
      if (command === 'mobile_immich_resolve') {
        sessionStorage.setItem('resolved', JSON.stringify(args));
        return window.resolutions.push(args);
      }
      return invoke(command, args);
    };
    window.finishConnect();
  });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await button('cached-0.jpg').tap();
  await button('Metadata').tap();
  await page.getByRole('button', { name: /Compare edits/ }).tap();
  const dialog = page.getByRole('dialog', { name: 'Choose edit' });
  const device = dialog.getByRole('button', { name: /This device/ });
  const remote = dialog.getByRole('button', { name: /Immich/ });
  await device.waitFor();
  assert.ok((await remote.boundingBox()).y >= (await device.boundingBox()).y + (await device.boundingBox()).height);
  assert.equal(await button('Apply edit').isDisabled(), true);
  await device.tap();
  await back();
  await dialog.waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: 'Photo info' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.resolutions), []);
  await back();
  await page.getByRole('heading', { name: 'Photo info' }).waitFor({ state: 'detached' });
  await back();
  await page.getByRole('dialog', { name: 'cached-0.jpg' }).waitFor({ state: 'detached' });
  await openMenuPage(page, 'Settings');
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  await page.getByRole('button', { name: /Two edits/ }).click();
  await remote.tap();
  await button('Use Immich edit').tap();
  await dialog.waitFor({ state: 'detached' });
  const writes = await page.evaluate(() => window.resolutions);
  assert.equal(writes.length, 1);
  assert.deepEqual([writes[0].scope, writes[0].assetId, writes[0].token, writes[0].remote], ['first', '0', 'revision1', true]);
  assert.match(writes[0].name, /^This device/);
  await page.getByRole('button', { name: /Two edits/ }).waitFor({ state: 'detached' });

  // Reopen the project in a new WebView. The native fixture returns the
  // selected edit and the saved snapshot through the normal editor commands.
  await page.reload();
  await page.waitForFunction(() => !!window.finishConnect);
  await page.evaluate(() => {
    const host = window.__TAURI_INTERNALS__;
    const invoke = host.invoke;
    const saved = JSON.parse(sessionStorage.getItem('resolved'));
    const path = '/first/0/cached-0.jpg';
    host.invoke = async (command, args) => {
      if (command === 'mobile_immich_open' && args.scope === saved.scope && args.selection.assetId === saved.assetId)
        return { path, assetId: saved.assetId, offline: true };
      if (command === 'load_metadata') return { adjustments: { exposure: saved.remote ? -1 : 2 } };
      if (command === 'load_image') return { width: 100, height: 75, is_raw: false };
      if (command === 'apply_adjustments') return invoke('mobile_immich_thumbnail', {});
      if (command === 'snapshot_list' && args.path === path) return [{ id: 'preserved', name: saved.name }];
      if (command === 'snapshot_state' && args.path === path && args.id === 'preserved')
        return { exposure: saved.remote ? 2 : -1 };
      if (command === 'save_metadata_and_update_thumbnail') {
        window.restored = [args.path, args.adjustments.exposure, args.historyKind];
        return;
      }
      return invoke(command, args);
    };
    window.finishConnect();
  });
  await button('cached-0.jpg').tap();
  await button('Edit Image').tap();
  await button('History').tap();
  await button('Snapshots').tap();
  await button(writes[0].name).tap();
  await button('Confirm').tap();
  await page.waitForFunction(() => !!window.restored);
  assert.deepEqual(await page.evaluate(() => window.restored), ['/first/0/cached-0.jpg', 2, 'snapshot']);
});

test('expired account retains open work on Back and removal requires a current review and separate copy consent', async (t) => {
  const page = await start(t, 'expired');
  const button = buttons(page);
  await page.evaluate(() => {
    window.finishConnect();
    window.isTauri = true;
    window.effects = [];
    window.copies = 2;
    const host = window.__TAURI_INTERNALS__;
    const invoke = host.invoke;
    host.invoke = async (command, args) => {
      if (command === 'mobile_immich_projects')
        return [{ assetId: '0', filename: 'cached-0.jpg', conflict: false, outputs: 1, revision: 'v1' }];
      if (command === 'mobile_transfer_jobs') {
        if (args.operation.discardAll) window.effects.push(['discard', args.scope, args.operation.copies]);
        return { revision: 1, jobs: '[]', copies: window.copies };
      }
      if (command === 'mobile_immich_logout') window.effects.push(['remove', args.removal.scope, args.removal.projects[0].revision]);
      return invoke(command, args);
    };
  });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await openMenuPage(page, 'Settings');
  await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  await button('Sign in again').waitFor();
  await button('Remove account data').click();
  const review = page.getByRole('dialog', { name: 'Remove account data' });
  await review.getByText('Removal blocked').waitFor();
  await button('Review discard').click();
  const purge = page.getByRole('dialog', { name: 'Confirm removal' });
  await purge.waitFor();
  await back();
  await review.waitFor();
  await back();
  await review.waitFor({ state: 'detached' });
  await button('Sign in again').waitFor();
  assert.deepEqual(await page.evaluate(() => window.effects), []);
  await button('Remove account data').click();
  await button('Review discard').click();
  const confirm = button('Discard and remove account data');
  assert.equal(await confirm.isDisabled(), true);
  await purge.getByRole('checkbox', { name: /temporary copies/ }).check();
  await page.evaluate(() => { window.copies = 3; });
  await confirm.click();
  await review.getByRole('alert').waitFor();
  assert.deepEqual(await page.evaluate(() => window.effects), []);
  await button('Review discard').click();
  assert.equal(await confirm.isDisabled(), true);
  await purge.getByRole('checkbox', { name: /3 temporary copies/ }).check();
  await confirm.click();
  await button('local.jpg').waitFor();
  assert.deepEqual(await page.evaluate(() => window.effects), [['discard', 'first', 3], ['remove', 'first', 'v1']]);
  assert.equal(await button('cached-0.jpg').count(), 0);
});

test('sign-out retains offline changes and removal affects only the reviewed account with colliding IDs', async (t) => {
  const page = await start(t, 'offline');
  const button = buttons(page);
  const account = async () => {
    await openMenuPage(page, 'Settings');
    await page.getByLabel('Immich', { exact: true }).filter({ visible: true }).tap();
  };
  const pending = () => page.evaluate(async () => {
    const { queuedFavorites } = await import('/src/mobile/immichFavorites.ts');
    return Promise.all(['first', 'second'].map(async (scope) => (await queuedFavorites(scope)).map(row => row.assetId)));
  });
  await page.evaluate(async () => {
    window.finishConnect();
    const { writeFavorite } = await import('/src/mobile/immichFavorites.ts');
    for (const scope of ['first', 'second']) {
      const photo = { id: '0', originalFileName: scope + '.jpg', favorite: false, version: 'v1' };
      await writeFavorite(scope, '0', true, true, { photo, knownValue: false });
    }
  });
  await account();
  await page.getByText('first.jpg', { exact: true }).waitFor();
  assert.equal(await page.getByText('second.jpg', { exact: true }).count(), 0);
  await button('Log Out').click();
  await button('local.jpg').waitFor();
  assert.deepEqual(await pending(), [['0'], ['0']]);
  await account();
  await page.locator('input[type=url]').fill('https://immich.example.org');
  await button('Continue').click();
  await page.getByLabel('Email').fill('first@example.org');
  await page.getByLabel('Password').fill('first-account');
  await button('Sign in').click();
  await page.waitForFunction(() => window.connections >= 2);
  await page.evaluate(() => window.finishConnect());
  await button('cached-0.jpg').waitFor();
  await account();
  await page.getByText('first.jpg', { exact: true }).waitFor();
  await button('Remove account data').click();
  await page.getByText('Unsent changes', { exact: true }).waitFor();
  await button('Review discard').click();
  await button('Discard and remove account data').click();
  await button('local.jpg').waitFor();
  assert.deepEqual(await pending(), [[], ['0']]);
});
