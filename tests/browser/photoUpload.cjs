const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { center, longPress } = require('./selectionGesture.cjs');

function provider({ pairs, shoot, background } = {}) {
  if (background) window.isTauri = true;
  const files = (
    shoot
      ? Array.from({ length: 15 }, (_, i) => 'DSC_' + (8147 + i) + '.JPG')
      : pairs
        ? ['IMG.ARW', 'IMG.JPG', 'IMG.jpeg', 'IMG.NEF', 'solo.dng', 'last.jpg']
        : ['gleich.JPG', 'gleich.JPG', 'zweite.ARW', 'letzte.DNG']
  ).map((name, i) => ({
    name,
    folder: 'DCIM/' + (pairs ? Math.floor(i / 2) : i),
    path: 'source:' + i,
    size: (i + 1) * 1024 * 1024,
  }));
  const phone = [{ name: 'phone.jpg', folder: 'folder', path: 'source:camera' }];
  const canvas = document.createElement('canvas');
  canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
  const bytes = new Promise((resolve) => canvas.toBlob((blob) => resolve(blob.arrayBuffer())));
  let handler = 0;
  window.calls = [];
  window.scans = [];
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    plugins: { os: { platform: 'android' } },
    transformCallback: () => ++handler,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'mobile_transfer_jobs': {
          if (!background || args.scope !== 'owner') throw 'unauthorized';
          const state = JSON.parse(localStorage.getItem('mock-native') ?? '{"revision":0,"jobs":[]}');
          const op = args.operation;
          const changed = () => {
            state.revision++;
            localStorage.setItem('mock-native', JSON.stringify(state));
          };
          if (op.changes) {
            if (window.storageError) throw 'storage';
            if (op.revision !== state.revision) return { conflict: true };
            for (const change of op.changes) {
              const index = state.jobs.findIndex((job) => job.id === change.id);
              state.jobs[index < 0 ? state.jobs.length : index] = change;
            }
            changed();
          } else if (op.forget) {
            state.jobs = state.jobs.filter((job) => job.id !== op.forget);
            changed();
          } else if (op.id) {
            const job = state.jobs.find((job) => job.id === op.id);
            if (op.paused !== undefined) job.paused = op.paused;
            changed();
          }
          const jobs = !op.changes && op.since !== state.revision ? JSON.stringify(state.jobs) : undefined;
          return { revision: state.revision, jobs };
        }
        case 'mobile_immich_scan':
          window.scans.push(args.scope);
          return [];
        case 'mobile_immich_profile':
          return { serverUrl: 'https://test.invalid', cached: null };
        case 'mobile_immich_connect':
          return { scope: 'owner', userName: 'Ada', items: [], offline: !!window.offline, more: false };
        case 'mobile_immich_resume':
          return { outputs: [], pending: 0 };
        case 'load_settings':
          return { language: 'de' };
        case 'get_or_create_internal_library_root':
          return '/photos';
        case 'mobile_immich_albums': {
          const writable = { id: 'trip', albumName: 'Reise', editable: true, assetCount: 1 };
          if (args.assetId) return args.assetId === '1' ? [writable] : [];
          return [writable, { id: 'readonly', albumName: 'Archiv', editable: false, assetCount: 5 }];
        }
        case 'mobile_immich_create_album':
          window.calls.push('create ' + args.name);
          return { id: 'new', albumName: args.name, editable: true, assetCount: 0 };
        case 'mobile_immich_membership':
          window.calls.push(args.albumId + ' ' + args.assetId);
          return args.member;
        case 'mobile_immich_transfer_wifi':
          return true;
        case 'mobile_immich_matches':
          if (!window.catalogCopies || args.scope !== 'owner') return [];
          return {
            complete: true,
            copies: window.catalogCopies.filter((copy) => args.checksums.includes(copy.checksum)),
          };
        case 'mobile_removable_cards':
          return window.cards ?? [];
        case 'mobile_pick_upload_source':
          if (window.cards) {
            window.picked = args.volume;
            if (window.cancel) return null;
            window.missing = false;
            window.cards = [{ volume: window.card.volume, sources: [window.card] }];
            return window.card;
          }
          if (window.phone) return { tree: 'content://external/camera', name: 'Kamera', card: false };
          return window.cancel ? null : { tree: 'content://external/card', name: 'DCIM', card: true };
        case 'mobile_upload_files':
          if (args.tree === 'content://external/camera') return { files: phone, more: false };
          return { files: args.next ? files.slice(2) : files.slice(0, 2), more: !args.next };
        case 'mobile_immich_check_source': {
          const index = [...files, ...phone].findIndex((file) => file.path === args.path);
          if (args.scope !== 'owner' || index < 0) throw 'unexpected source';
          if (args.path === window.unreadable) throw 'source';
          return {
            checksum: index.toString(16).repeat(40),
            size: files[index]?.size,
            existing:
              args.online && !window.unknown ? window.allPresent || (pairs && [0, 5].includes(index)) || false : null,
          };
        }
        case 'mobile_source_thumbnail':
          return canvas.toDataURL('image/jpeg').split(',')[1];
        case 'mobile_import_document':
          window.calls.push('import');
          break;
        case 'mobile_immich_stage_original': {
          const key = [args.scope, args.jobId, args.path].join('/');
          if (sessionStorage.getItem(key)) return sessionStorage.getItem(key);
          if (window.missing) throw 'source';
          window.calls.push([args.path, args.required]);
          if (window.full && args.path === 'source:2') throw 'no-space';
          const digest = files
            .findIndex((file) => file.path === args.path)
            .toString(16)
            .repeat(40);
          sessionStorage.setItem(key, digest);
          return digest;
        }
        case 'mobile_immich_remove_copies': {
          const { scope, jobId, copies } = args;
          if ((!copies.length && !args.discard) || scope !== 'owner') throw 'invalid';
          if (window.cleanupError) throw 'storage';
          for (const [path, checksum, assetId] of copies) {
            const key = [scope, jobId, path].join('/');
            if (sessionStorage.getItem(key) !== checksum || (!args.discard && path !== 'source:' + assetId))
              throw 'invalid';
          }
          for (const [path] of copies) sessionStorage.removeItem([scope, jobId, path].join('/'));
          return;
        }
        case 'mobile_immich_upload_original': {
          if (shoot && args.path === 'source:14' && !window.retry) throw 'invalid';
          const index = [...files, ...phone].findIndex((file) => file.path === args.path);
          window.calls.push(args.path);
          if (window.block === args.path) {
            window.block = undefined;
            await new Promise((resolve) => (window.finishRead = resolve));
          }
          if (args.checksum !== index.toString(16).repeat(40)) throw 'changed';
          if (window.missing && !sessionStorage.getItem([args.scope, args.stagedJob, args.path].join('/')))
            throw 'source';
          const photo = {
            id: String(index),
            originalFileName: [...files, ...phone][index].name,
            version: '1',
            fileCreatedAt: '2026-03-01T10:00:00Z',
          };
          window.catalogCopies?.push({ ...photo, checksum: args.checksum, owned: true, state: 'timeline' });
          return { photo, existing: index === 1 };
        }
        case 'mobile_immich_thumbnail':
          return bytes;
        default:
          return [];
      }
    },
  };
}

test('direct card upload preserves selection until start, handles equal names and reopens the confirmed Immich asset', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await page.getByText('4 Dateien ausgewählt · 10 MB').waitFor();
  await longPress(page, button('gleich.JPG').first(), async (move) => move(await center(button('gleich.JPG').last())));
  await page.getByText('2 Dateien ausgewählt · 7 MB').waitFor();
  await button('gleich.JPG').first().tap();
  await button('gleich.JPG').last().tap();
  await button('letzte.DNG').tap();
  await button('Weiter').tap();
  await page.getByText('Direkt von der SD-Karte').waitFor();
  await back();
  await page.getByText('3 Dateien ausgewählt · 6 MB').waitFor();
  await page.evaluate(() => {
    window.cancel = true;
  });
  await page.getByRole('button', { name: /DCIM/ }).tap();
  await page.getByText('3 Dateien ausgewählt · 6 MB').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await button('Weiter').tap();
  await button('3 Dateien hochladen').tap();
  await page.getByText('Upload bestätigt', { exact: true }).filter({ visible: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['source:0', 'source:1', 'source:2']);
  await button('In Fotos ansehen').tap();
  assert.equal(await button('gleich.JPG').count(), 2);
  await button('zweite.ARW').tap();
  await page.locator('dialog img[alt="zweite.ARW"]').waitFor();
});

test('a different folder resets selection and lost access can only be restored with the original grant', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.addStyleTag({
    content:
      'html {font-size:21px!important} .app-screen,.safe-area {padding-top:26px!important;padding-bottom:48px!important}',
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await page.getByText('4 Dateien ausgewählt · 10 MB').waitFor();
  await button('Keine').tap();
  assert.ok(await button('Weiter').isDisabled());
  await page.evaluate(() => {
    window.phone = true;
    window.missing = true;
  });
  await page.getByRole('button', { name: /DCIM/ }).tap();
  await page.getByText('1 Datei ausgewählt', { exact: true }).waitFor();
  await button('Weiter').tap();
  await page.getByText('Handy · Kamera', { exact: true }).filter({ visible: true }).waitFor();
  assert.equal(await page.getByText('Direkt von der SD-Karte').count(), 0);
  const cta = button('1 Datei hochladen');
  const bounds = await cta.boundingBox();
  assert.ok(bounds.y + bounds.height <= 592);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === 320));
  await cta.tap();
  // A durable queue write precedes the first source read. Keep access
  // revoked until the failed read has actually reached the job details.
  await page.getByText('phone.jpg wurde nicht bestätigt.').waitFor();
  await page.evaluate(() => {
    window.missing = false;
    window.phone = false;
  });
  await button('Ordner öffnen').tap();
  assert.deepEqual(await page.evaluate(() => window.calls), ['source:camera']);
  await page.evaluate(() => {
    window.phone = true;
  });
  await button('Ordner öffnen').tap();
  await page.getByText('Upload bestätigt', { exact: true }).filter({ visible: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['source:camera', 'source:camera']);
});

test('offline card transfer withholds release on low storage and resumes from phone copies after restart', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider);
  await page.addInitScript(() => {
    window.offline = true;
    window.full = true;
    window.missing = !!sessionStorage.getItem('removed');
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const text = (name) => page.getByText(name, { exact: true }).filter({ visible: true }).first();
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await text('4 Dateien ausgewählt · 10 MB').waitFor();
  await button('Weiter').tap();
  await text('Kopieren').tap();
  await back();
  await button('Weiter').tap();
  await text('Kopieren ist möglich. Der Upload wartet auf WLAN.').waitFor();
  await button('Kopieren, später hochladen').tap();
  await page.getByText('Nicht genug Speicherplatz').waitFor();
  assert.equal(await page.getByText('SD-Karte kann entfernt werden').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ['source:0', 10485760],
    ['source:1', 9437184],
    ['source:2', 7340032],
    ['source:3', 7340032],
  ]);
  await page.evaluate(() => {
    window.full = false;
  });
  await button('Erneut versuchen').tap();
  await page.getByText('SD-Karte kann entfernt werden').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.slice(4)), [['source:2', 3145728]]);
  await page.evaluate(() => sessionStorage.setItem('removed', 'true'));
  await page.reload();
  await button('Menü').tap();
  await button('Übertragungen').tap();
  await page.getByRole('button', { name: /DCIM/ }).tap();
  await page.getByText('SD-Karte kann entfernt werden').waitFor();
  await text('Warten auf WLAN').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), []);
  await page.evaluate(() => {
    window.offline = false;
    window.dispatchEvent(new Event('irris-network'));
  });
  await text('Upload bestätigt').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['source:0', 'source:1', 'source:2', 'source:3']);
  await button('In Fotos ansehen').tap();
  assert.equal(await button('gleich.JPG').count(), 2);
  assert.equal(await button('zweite.ARW').count(), 1);
  assert.equal(await button('letzte.DNG').count(), 1);
});

test('card copy controls and permission recovery stay reachable at 320px with large text', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  for (const inset of [18, 48]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(5000);
    await page.addInitScript(provider);
    await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
    await page.addStyleTag({
      content: `html{font-size:21px!important} .app-screen{padding-block:26px ${inset}px!important}`,
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const text = (name) => page.getByText(name, { exact: true }).filter({ visible: true }).first();
    await button('Menü').tap();
    await button('Foto Upload').tap();
    await text('4 Dateien ausgewählt · 10 MB').waitFor();
    await button('Weiter').tap();
    await text('Kopieren').tap();
    const start = button('Kopieren und hochladen');
    const bounds = await start.boundingBox();
    assert.ok(bounds.y + bounds.height <= 640 - inset);
    await page.evaluate(() => {
      window.missing = true;
    });
    await start.tap();
    await text('SD-Karte fehlt').waitFor();
    assert.equal(await page.getByText('SD-Karte kann entfernt werden').count(), 0);
    assert.deepEqual(await page.evaluate(() => window.calls), []);
    await page.evaluate(() => {
      window.missing = false;
    });
    await button('Ordner öffnen').tap();
    await text('Upload bestätigt').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await page.evaluate(() => window.__handleAndroidBack());
    await text('Übertragungen').waitFor();
    await page.close();
  }
});

test('RAW and JPEG share one tile per folder, only the new files in the chosen format reach Immich', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider, { pairs: true });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await page.getByText('6 Dateien · 2 bereits in Immich').waitFor();
  await page.getByText('4 Dateien ausgewählt · 14 MB').waitFor();
  assert.equal(await page.getByText('RAW + JPEG', { exact: true }).count(), 1);
  await button('RAW').tap();
  await page.getByText('3 Dateien · 1 bereits in Immich').waitFor();
  await page.getByText('2 Dateien ausgewählt · 9 MB').waitFor();
  await button('solo.dng').tap();
  await button('JPEG').tap();
  await page.getByText('2 Dateien ausgewählt · 5 MB').waitFor();
  await button('Keine').tap();
  assert.ok(await button('Weiter').isDisabled());
  await button('Alle neuen').tap();
  await button('Alle').tap();
  await page.getByText('3 Dateien ausgewählt · 9 MB').waitFor();
  await button('Weiter').tap();
  await page.evaluate(() => window.__handleAndroidBack());
  await page.getByText('3 Dateien ausgewählt · 9 MB').waitFor();
  await button('JPEG').tap();
  await button('Weiter').tap();
  await button('2 Dateien hochladen').tap();
  await page.getByText('Upload bestätigt', { exact: true }).filter({ visible: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['source:1', 'source:2']);
  await button('In Fotos ansehen').tap();
  await page.evaluate(() => {
    window.allPresent = true;
  });
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await page.getByText('6 Dateien · 6 bereits in Immich').waitFor();
  await page.getByText('Keine neuen Dateien').waitFor();
  assert.ok(await button('Weiter').isDisabled());
  await page.evaluate(() => window.__handleAndroidBack());
  await button('Fotos').waitFor();
});

test('one unreadable file does not prevent preparing the other originals with an unknown Immich status', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider, { pairs: true });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.evaluate(() => {
    window.unknown = true;
    window.unreadable = 'source:4';
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await page.getByText('6 Dateien · Immich-Status unbekannt').waitFor();
  await page.getByText('1 Datei konnte nicht geöffnet werden').waitFor();
  await page.getByText('5 Dateien ausgewählt · 16 MB').waitFor();
  await button('RAW').tap();
  await page.getByText('2 Dateien ausgewählt · 5 MB').waitFor();
  await button('Weiter').tap();
  await button('2 Dateien hochladen').tap();
  await page.getByText('Upload bestätigt', { exact: true }).filter({ visible: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['source:0', 'source:3']);
});

test('one pair with two new originals gets two confirmations, a partial pair gets one', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider, { pairs: true });
  await page.addInitScript(() => (window.catalogCopies = []));
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await page.getByText('6 Dateien · 2 bereits in Immich').waitFor();
  await button('Weiter').tap();
  await button('4 Dateien hochladen').tap();
  await page.getByText('Upload bestätigt', { exact: true }).filter({ visible: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['source:1', 'source:3', 'source:2', 'source:4']);
  await button('In Fotos ansehen').tap();
  for (const name of ['IMG.JPG', 'IMG.NEF', 'IMG.jpeg', 'solo.dng']) assert.equal(await button(name).count(), 1);
  // The online upload check is still stale, but the account catalog now
  // confirms the uploaded files by checksum.
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await page.getByText('6 Dateien · 6 bereits in Immich').waitFor();
  await page.getByText('Keine neuen Dateien').waitFor();
  assert.ok(await button('Weiter').isDisabled());

  // Trash blocks a repeat upload. Only permanent deletion releases the
  // JPEG, even while the job remains in history and its RAW stays backed up.
  await page.evaluate(() => (window.catalogCopies.find((copy) => copy.id === '1').state = 'trash'));
  await page.getByRole('button', { name: /DCIM/ }).tap();
  await page.getByText('6 Dateien · Immich-Status unbekannt').waitFor();
  assert.ok(await button('Weiter').isDisabled());
  await page.evaluate(() => (window.catalogCopies = window.catalogCopies.filter((copy) => copy.id !== '1')));
  await page.getByRole('button', { name: /DCIM/ }).tap();
  await page.getByText('1 Datei ausgewählt · 2 MB').waitFor();
  assert.equal(await button('IMG.JPG').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await page.evaluate(() => window.calls), ['source:1', 'source:3', 'source:2', 'source:4']);
});

for (const stage of [false, true]) {
  test(
    (stage ? 'staged' : 'direct') + ' uploads retain a writable destination through Back without early writes',
    async (t) => {
      const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: stage ? { width: 320, height: 640 } : { width: 360, height: 780 },
        hasTouch: true,
        isMobile: true,
      });
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom: stage ? 48 : 24 } });
      page.setDefaultTimeout(6000);
      await page.addInitScript(provider);
      await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
      if (stage) await page.addStyleTag({ content: 'html {font-size:125%!important}' });
      const button = (name) => page.getByRole('button', { name, exact: true });
      const target = page.getByRole('button', { name: /^Immich-Album/ });
      const back = () => page.evaluate(() => window.__handleAndroidBack());
      await button('Menü').tap();
      await button('Foto Upload').tap();
      await page.getByText('4 Dateien ausgewählt · 10 MB').waitFor();
      await button('Weiter').tap();
      if (stage) await page.getByText('Kopieren', { exact: true }).tap();
      await target.tap();
      await button('Reise').waitFor();
      assert.equal(await button('Archiv').count(), 0);
      if (process.env.ALBUM_SCREENSHOTS)
        await page.screenshot({ path: process.env.ALBUM_SCREENSHOTS + '/target-' + (stage ? '320' : '360') + '.png' });
      await back();
      await target.tap();
      await button('Reise').tap();
      await back();
      await button('Weiter').tap();
      await target.getByText('Reise').waitFor();
      if (stage) {
        await target.tap();
        await page.getByRole('button', { name: /^Ohne Album/ }).tap();
        await target.getByText('Ohne Album · Nur in „Fotos“').waitFor();
        await target.tap();
        await button('Neues Album erstellen').tap();
        await page.getByRole('textbox', { name: 'Albumname' }).fill('  Berge  ');
        await button('Als Ziel wählen').tap();
        await target.getByText('Berge').waitFor();
      }
      assert.deepEqual(await page.evaluate(() => window.calls), []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), stage ? 320 : 360);
      if (process.env.ALBUM_SCREENSHOTS)
        await page.screenshot({ path: process.env.ALBUM_SCREENSHOTS + '/setup-' + (stage ? '320' : '360') + '.png' });
      await button(stage ? 'Kopieren und hochladen' : '4 Dateien hochladen').tap();
      await button('In Fotos ansehen').waitFor();
      await page.getByText(stage ? 'Album „Berge“' : 'Album „Reise“').waitFor();
      assert.deepEqual(
        await page.evaluate(() =>
          window.calls.filter((call) => typeof call === 'string' && !call.startsWith('source:')),
        ),
        stage ? ['create Berge', 'new 0', 'new 1', 'new 2', 'new 3'] : ['trip 0', 'trip 2', 'trip 3'],
      );
      if (process.env.ALBUM_SCREENSHOTS)
        await page.screenshot({
          path: process.env.ALBUM_SCREENSHOTS + '/transfer-' + (stage ? '320' : '360') + '.png',
        });
      await back();
      await page.getByRole('button', { name: /DCIM/ }).waitFor();
    },
  );
}

function removableCard() {
  window.cards = [];
  window.card = { volume: '1234-ABCD', tree: 'content://external/card', name: 'DCIM', card: true };
  window.insert = (volume = window.card.volume, grant = true) => {
    window.missing = volume !== window.card.volume || !grant;
    window.cards = volume
      ? [
          {
            volume,
            sources: grant ? [{ ...window.card, tree: window.card.tree + (window.missing ? '2' : ''), volume }] : [],
          },
        ]
      : [];
    window.dispatchEvent(new Event('irris-storage'));
  };
}

test('library offers the mounted card only, asks for its folder and reuses the same selection after reinsertion', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider, { pairs: true });
  await page.addInitScript(removableCard);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const back = () => page.evaluate(() => window.__handleAndroidBack());
  await button('Bibliothek').tap();
  const notice = page.getByRole('button', { name: /SD-Karte erkannt/ });
  assert.equal(await notice.count(), 0);
  await page.evaluate(() => window.insert(undefined, false));
  await notice.waitFor();
  assert.doesNotMatch(await notice.innerText(), /DCIM|Aufnahmen/);
  await page.evaluate(() => (window.cancel = true));
  await notice.tap();
  await notice.waitFor();
  assert.equal(await page.evaluate(() => window.picked), '1234-ABCD');
  await page.evaluate(() => (window.cancel = false));
  await notice.tap();
  await page.getByText('4 Dateien ausgewählt · 14 MB').waitFor();
  await button('solo.dng').tap();
  await page.evaluate(() => window.insert(null));
  await page.getByText('SD-Karte fehlt', { exact: true }).waitFor();
  assert.equal(await button('Weiter').isVisible(), false);
  await page.evaluate(() => window.insert('5678-EFAB'));
  await page.getByText('SD-Karte fehlt', { exact: true }).waitFor();
  await page.evaluate(() => window.insert());
  await page.getByText('3 Dateien ausgewählt · 9 MB').waitFor();
  await button('Weiter').tap();
  await page.evaluate(() => window.insert(null));
  await page
    .getByText(/SD-Karte fehlt/)
    .filter({ visible: true })
    .waitFor();
  assert.equal(await button('3 Dateien hochladen').isEnabled(), false);
  await page.evaluate(() => window.insert());
  await back();
  await back();
  await notice.filter({ hasText: 'DCIM · 4 Aufnahmen' }).waitFor();
  await page.evaluate(() => (window.cancel = true));
  await notice.tap();
  await page.getByText('4 Dateien ausgewählt · 14 MB').waitFor();
  await back();
  await page.evaluate(() => window.insert(null));
  await notice.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => window.calls), []);
});

test('removing the card during direct transfer waits for the original folder and resumes the same job', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  for (const inset of [18, 48]) {
    const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
    page.setDefaultTimeout(5000);
    await page.addInitScript(provider);
    await page.addInitScript(removableCard);
    await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
    await page.addStyleTag({
      content: `html{font-size:21px!important} .app-screen{padding-block:26px ${inset}px!important}`,
    });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const text = (name) => page.getByText(name, { exact: true }).filter({ visible: true }).first();
    await button('Bibliothek').tap();
    await page.evaluate(() => {
      window.insert();
      window.block = 'source:1';
    });
    const notice = page.getByRole('button', { name: /SD-Karte erkannt/ }).filter({ hasText: 'DCIM · 4 Aufnahmen' });
    await notice.scrollIntoViewIfNeeded();
    const box = await notice.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 320 && box.y + box.height <= 640 - inset);
    await notice.tap();
    await button('Weiter').tap();
    await button('4 Dateien hochladen').tap();
    await page.waitForFunction(() => window.finishRead);
    await page.evaluate(() => window.insert(null));
    await text('SD-Karte fehlt').waitFor();
    await text('Danach geht es automatisch weiter.').waitFor();
    assert.equal(await page.getByText('SD-Karte kann entfernt werden').count(), 0);
    await page.evaluate(() => {
      window.finishRead();
      window.insert('5678-EFAB');
    });
    await text('SD-Karte fehlt').waitFor();
    await page.evaluate(() => window.insert(undefined, false));
    await button('Ordner öffnen').waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls), ['source:0', 'source:1']);
    await button('Ordner öffnen').tap();
    await text('Upload bestätigt').waitFor();
    assert.deepEqual(await page.evaluate(() => window.calls), [
      'source:0',
      'source:1',
      'source:1',
      'source:2',
      'source:3',
    ]);
    await page.evaluate(() => window.__handleAndroidBack());
    await text('Übertragungen').waitFor();
    assert.equal(await page.getByRole('button', { name: /DCIM/ }).count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await page.close();
  }
});

for (const automatic of [true, false]) {
  test((automatic ? 'automatic' : 'manual') + ' removal waits for the last confirmation across restart', async (t) => {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
    t.after(() => browser.close());
    const width = automatic ? 360 : 320;
    const page = await browser.newPage({
      viewport: { width, height: automatic ? 780 : 640 },
      hasTouch: true,
      isMobile: true,
    });
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, bottom: automatic ? 18 : 48 } });
    page.setDefaultTimeout(7500);
    await page.addInitScript(provider, { shoot: true });
    await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
    const largeText = async () => {
      if (!automatic) await page.addStyleTag({ content: 'html {font-size:125%!important}' });
    };
    await largeText();
    const button = (name) => page.getByRole('button', { name, exact: true });
    const tap = (name) => button(name).tap();
    const back = () => page.evaluate(() => window.__handleAndroidBack());
    const toggle = page.getByRole('switch', { name: /^Kopien automatisch entfernen/ });
    const remove = button('Kopien vom Handy entfernen');
    const copies = () =>
      page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith('owner/')).length);
    const shot = async (label) => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (process.env.CLEANUP_SCREENSHOTS)
        await page.screenshot({
          animations: 'disabled',
          path: process.env.CLEANUP_SCREENSHOTS + '/' + label + '-' + width + '.png',
        });
    };
    await tap('Menü');
    await tap('Foto Upload');
    await page.getByText('15 Dateien ausgewählt · 120 MB').waitFor();
    await tap('Weiter');
    assert.equal(await toggle.count(), 0);
    await page.getByText('Kopieren', { exact: true }).tap();
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    if (!automatic) await toggle.tap();
    await back();
    await tap('Weiter');
    assert.equal(await toggle.getAttribute('aria-checked'), String(automatic));
    await toggle.scrollIntoViewIfNeeded();
    await shot('setup');
    await tap('Kopieren und hochladen');
    await page.getByText(/Alle temporären Kopien bleiben/).waitFor();
    await page.getByText('14 / 15').waitFor();
    assert.equal(await copies(), 15);
    assert.equal(await remove.count(), 0);
    await shot('failed');
    await page.reload();
    await largeText();
    await tap('Menü');
    await tap('Übertragungen');
    await page.getByRole('button', { name: /14\/15/ }).tap();
    await page.getByText('SD-Karte kann entfernt werden').waitFor();
    assert.equal(await copies(), 15);
    assert.equal(await remove.count(), 0);
    await page.evaluate(() => {
      window.retry = true;
    });
    await tap('Erneut versuchen');
    if (!automatic) {
      await remove.waitFor();
      assert.equal(await copies(), 15);
      await remove.scrollIntoViewIfNeeded();
      await shot('kept');
      await page.evaluate(() => {
        window.cleanupError = true;
      });
      await remove.tap();
      await page.getByText('Kopien konnten nicht entfernt werden').filter({ visible: true }).waitFor();
      assert.equal(await copies(), 15);
      await shot('retry');
      await page.evaluate(() => {
        window.cleanupError = false;
      });
      await remove.tap();
    }
    await page.getByText(/Temporäre Kopien vom Handy entfernt/).waitFor();
    assert.equal(await copies(), 0);
    assert.equal(await remove.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.calls), ['source:14']);
    await shot('done');
    await back();
    await page.getByRole('button', { name: /15\/15/ }).tap();
    await tap('In Fotos ansehen');
    await button('DSC_8161.JPG').waitFor();
  });
}

test('switching library views preserves a staged selection, its destination and the running transfer', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider);
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const switchView = async (view) => {
    await button('Menü').tap();
    await button('Einstellungen').tap();
    await button(view).tap();
    await page.evaluate(() => window.__handleAndroidBack());
  };
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await page.getByText('4 Dateien ausgewählt · 10 MB').waitFor();
  await button('letzte.DNG').tap();
  await button('Weiter').tap();
  const copy = page.getByRole('button', { name: 'Kopieren', exact: true });
  await copy.tap();
  const target = page.getByRole('button', { name: /^Immich-Album/ });
  await target.tap();
  await button('Reise').tap();
  await switchView('Kompakt');
  await target.getByText('Reise').waitFor();
  await page.getByRole('heading', { name: '3 Dateien · 6 MB' }).waitFor();
  await page.getByText('SD-Karte · DCIM', { exact: true }).filter({ visible: true }).waitFor();
  assert.equal(await copy.getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => {
    window.block = 'source:0';
  });
  await button('Kopieren und hochladen').tap();
  await page.waitForFunction(() => !!window.finishRead);
  await switchView('Fotografisch');
  await page.getByText('Album „Reise“').filter({ visible: true }).waitFor();
  await page.evaluate(() => window.finishRead());
  await button('In Fotos ansehen').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls.filter((call) => typeof call === 'string')), [
    'source:0',
    'source:1',
    'source:2',
    'trip 0',
    'trip 2',
  ]);
});

test('Android owns copying and upload across a failed admission, pause, read failure and WebView restart', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider, { shoot: true, background: true });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  await page.addStyleTag({ content: 'html{font-size:20px!important}' });
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const jobs = () => page.evaluate(() => JSON.parse(localStorage.getItem('mock-native'))?.jobs ?? []);
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await button('Weiter').tap();
  await button('Kopieren').first().tap();
  await page.evaluate(() => {
    window.storageError = true;
  });
  await button('Kopieren und hochladen').tap();
  await button(/Speichern fehlgeschlagen/).tap();
  assert.deepEqual(await jobs(), []);
  await page.evaluate(() => {
    window.storageError = false;
  });
  await button('Kopieren und hochladen').tap();
  await button('Pausieren').tap();
  await button('Fortsetzen').waitFor();
  const [before] = await jobs();
  assert.equal(before.items.length, 15);
  assert.deepEqual(await page.evaluate(() => window.scans), ['owner']);
  assert.ok(before.stage && before.paused);
  await button('Fortsetzen').tap();
  await button('Pausieren').waitFor();
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('mock-native'));
    state.jobs[0].items.forEach((item, index) => {
      if (index === 14) Object.assign(item, { status: 'failed', error: 'source' });
      else Object.assign(item, { status: 'uploaded', assetId: String(index), copy: index.toString(16).repeat(40) });
    });
    state.revision++;
    localStorage.setItem('mock-native', JSON.stringify(state));
  });
  const check = async () => {
    await page.getByText('DSC_8161.JPG', { exact: false }).first().waitFor();
    assert.equal(await page.getByText('SD-Karte kann entfernt werden').count(), 0);
    const stored = await jobs();
    assert.equal(stored.length, 1);
    assert.equal(stored[0].id, before.id);
    assert.equal(stored[0].items.filter((item) => item.status === 'uploaded').length, 14);
    assert.deepEqual(await page.evaluate(() => window.calls), []);
  };
  await check();
  // Fourteen native confirmations coalesce into one scoped catalog refresh.
  await page.waitForFunction(() => window.scans.length > 1);
  assert.deepEqual(await page.evaluate(() => window.scans), ['owner', 'owner']);
  await page.reload();
  await button('Menü').tap();
  await button('Übertragungen').tap();
  await button(/DCIM/).first().tap();
  await check();
});

test('overlap confirms only new originals and cancelling leaves the older transfer and all of its copies alone', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(5000);
  await page.addInitScript(provider, { background: true });
  await page.goto(process.env.APP_URL ?? 'http://localhost:1420/');
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const jobs = () => page.evaluate(() => JSON.parse(localStorage.getItem('mock-native'))?.jobs ?? []);
  const confirm = (name) => page.getByRole('dialog').last().getByRole('button', { name, exact: true }).tap();
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await button('zweite.ARW').tap();
  await button('letzte.DNG').tap();
  await button('Weiter').tap();
  await button('Kopieren').first().tap();
  await button('Kopieren und hochladen').tap();
  await button('Pausieren').tap();
  await button('Fortsetzen').waitFor();
  const [before] = await jobs();
  await page.reload();
  await page.addStyleTag({ content: 'html{font-size:20px!important}' });
  await button('Menü').tap();
  await button('Foto Upload').tap();
  await button('Weiter').tap();
  await page.getByText(/2 bereits eingeplant/).waitFor();
  await button('2 weitere hochladen').tap();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock-native')).jobs.length === 2);
  assert.deepEqual(
    (await jobs()).map((job) => job.items.length),
    [2, 2],
  );
  assert.deepEqual((await jobs())[0], before);
  await page.reload();
  await button('Menü').tap();
  await button('Übertragungen').tap();
  await button(/DCIM/).first().tap();
  await button('Auftrag abbrechen').tap();
  await confirm('Auftrag abbrechen');
  await button('Aus Verlauf entfernen').tap();
  await confirm('Aus Verlauf entfernen');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock-native')).jobs.length === 1);
  assert.deepEqual(await jobs(), [before]);
  await button(/DCIM/).first().tap();
  await button('Auftrag abbrechen').tap();
  assert.equal(
    await page.getByRole('switch', { name: /Zwischenkopien verwerfen/ }).getAttribute('aria-checked'),
    'false',
  );
  await confirm('Auftrag abbrechen');
  await button('Zwischenkopien verwerfen').waitFor();
  assert.equal(await button('Aus Verlauf entfernen').count(), 0);
  assert.equal((await jobs())[0].cleanup, undefined);
  await button('Zwischenkopien verwerfen').tap();
  await confirm('Zwischenkopien verwerfen');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mock-native')).jobs[0].cleanup === 'discard');
});
