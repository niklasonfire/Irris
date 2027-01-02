import { listen } from '@tauri-apps/api/event';
import { removeAccount, type RemovalReview } from './AccountRemoval';
import { ImmichProfile, type SignIn } from './ImmichProfile';
import { ImmichArchive } from './ImmichArchive';
import { SelectionMode } from './ImmichSelection';
import { useMobileUpdates } from './MobileUpdates';
import { useImmichSync } from './immichMutations';
import { MobileAiSettings } from './MobileModels';
import { DisplaySettings, libraryView } from './DisplaySettings';
import { applyTheme, DEFAULT_THEME_ID } from '@rapidraw/utils/themes';
import ImmichSearch, { type SearchSelection } from './ImmichSearch';
import { useDeviceAlbums, type DeviceAlbum } from './DeviceAlbums';
import PhotoLibrary, { CollectionRow, type LibraryPage } from './Library';
import type { GalleryItem } from './gallery';
import type { Saved } from './ImmichViewer';
import LocalLibrary from './LocalLibrary';
import { EditPreviews, useRecentEdits, recentItems } from './recentEdits';
import { PhotoUpload } from './PhotoUpload';
import type { UploadCard } from './uploadSource';
import { OpenPhoto } from './OpenPhoto';
import { Transfers, UploadList, UploadDetails, MobileDataSwitch } from './OriginalUploads';
import { ReplayFeedback } from './ReplayFeedback';
import { TransferFeedback, type Receipt } from './TransferFeedback';
import { useUploads } from './useUploads';
import { jobDone, type TransferOptions } from './uploadQueue';
import { LibraryHeader, ImmichStacks, connectionError, type Timeline, type ConnectionError } from './ImmichLibrary';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { AppMenu, MobileNavigation, MenuScreen, Help, type MenuPage } from './MobileNavigation';
import { productName, version } from '../../src-tauri/tauri.conf.json';
import { version as rapidRawVersion } from '../../.rapidraw/src-tauri/tauri.conf.json';
import rapidRawRevision from '../../.rapidraw/.source-revision?raw';
import { Images, Info, LoaderCircle, Library, Search } from 'lucide-react';
import { useSettingsStore } from '@rapidraw/store/useSettingsStore';
import type { AppSettings } from '@rapidraw/types/settings';
import { Invokes } from '@rapidraw/types/invokes';

const tabs = [
  { id: 'photos', label: 'video.timelapse.photos', Icon: Images },
  { id: 'albums', label: 'library.header.title', Icon: Library },
  { id: 'search', label: 'mobile.search', Icon: Search },
] as const;

type Tab = (typeof tabs)[number]['id'];
type Page = MenuPage | 'devices' | 'recent' | DeviceAlbum;

function onlyLocal(items: GalleryItem[]) {
  return items.filter((item) => item.local);
}

export default function MobileApp() {
  const { t, i18n } = useTranslation();
  const updates = useMobileUpdates();
  const [selecting, setSelecting] = useState(false);
  const [tab, setTab] = useState<Tab>('photos');
  const [selected, setSelected] = useState<string | null>(null);

  const [search, setSearch] = useState<SearchSelection>();
  const [view, setView] = useState(libraryView);
  const [library, setLibrary] = useState<LibraryPage[]>([]);
  const [menu, setMenu] = useState(false);
  const [pages, setPages] = useState<Page[]>([]);
  const page = pages.at(-1);
  const album = pages.findLast((entry) => typeof entry === 'object');
  const device = useDeviceAlbums(tab === 'albums' || pages.includes('devices'), album?.id, openPage);
  const manageAlbums = () => openPage('devices');
  const deviceTitle = t('mobile.deviceAlbums.title');
  const showGrid = (!page && tab === 'photos') || page === 'recent' || typeof page === 'object';
  const [server, setServer] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<ConnectionError>();
  const [timeline, setTimeline] = useState<Timeline>();
  const recent = useRecentEdits(timeline?.scope, pages.includes('recent'));
  const { uploads, jobs, loadFailed, reload } = useUploads(timeline, published);
  const [jobId, setJobId] = useState<string>();
  const [uploadCard, setUploadCard] = useState<UploadCard>();
  const transfer = jobs.find((job) => job.id === jobId);
  const pending = jobs.filter((job) => !jobDone(job)).length;

  const navigation = useRef(0);
  useLayoutEffect(() => applyTheme(DEFAULT_THEME_ID), []);

  function published({ cover, members }: Saved) {
    setTimeline((current) => {
      if (!current || current.scope !== timeline?.scope) return current;
      const items = [cover, ...current.items.filter((item) => !members.includes(item.id))];
      items.sort((a, b) => (b.fileCreatedAt ?? '').localeCompare(a.fileCreatedAt ?? ''));
      return { ...current, items };
    });
  }

  useEffect(()=>{
    function show(event: Event) {
      const {scope,id}=(event as CustomEvent).detail;
      if (!uploads || uploads.scope !== scope || !uploads.jobs().some(job=>job.id===id)) return;
      navigation.current++;
      setTab('albums');
      setJobId(id);
      setPages(['transfers','transfer']);
    }
    window.addEventListener('irris-transfer',show);
    return ()=>window.removeEventListener('irris-transfer',show);
  },[uploads]);
  const [receipt, setReceipt] = useState<Receipt>();
  const accepting = useRef(false);
  const dismissTransfer = useCallback(() => setReceipt(undefined), []);
  async function enqueue(paths: string[], options?: TransferOptions) {
    if (!uploads || !paths.length || accepting.current) return false;
    accepting.current = true;
    const origin = navigation.current;
    try {
      const result = await uploads.accept(paths, options);
      if (navigation.current !== origin) return false;
      setReceipt(undefined);
      if (page === 'upload') {
        navigation.current++;
        setTab('albums');
        setLibrary([]);
        const single = result.ids.length === 1;
        setJobId(single ? result.ids[0] : undefined);
        setPages(single ? ['transfers', 'transfer'] : ['transfers']);
      }
      if (page !== 'upload' || result.ids.length > 1) setReceipt({ owner: uploads, result });
      return true;
    } catch (reason) {
      if (navigation.current === origin)
        setReceipt({
          owner: uploads,
          error: reason instanceof Error && reason.message === 'source' ? 'source' : 'storage',
        });
      return false;
    } finally {
      accepting.current = false;
    }
  }

  function navigate(next: Tab) {
    navigation.current++;
    setPages([]);
    setTab(next);
  }

  function backInLibrary() {
    setLibrary((pages) => pages.slice(0, -1));
  }

  function openPage(next: Page, card?: UploadCard) {
    navigation.current++;
    setMenu(false);
    if (next === 'transfers' && page === 'transfer') return back();
    if (next === 'upload' && !pages.includes(next)) setUploadCard(card);
    setPages((current) => [...current.filter((entry) => entry !== next), next]);
  }

  function back() {
    navigation.current++;
    setPages((current) => current.slice(0, -1));
  }

  async function logout(removal?: RemovalReview) {
    setBusy(true);
    try {
      if (removal) {
        if (!timeline || timeline.scope !== removal.scope || timeline.sessionId !== removal.sessionId) throw 'changed';
        await removeAccount(timeline, removal);
      } else {
        await invoke('mobile_immich_logout');
      }
      setUploadCard(undefined);
      setReceipt(undefined);
      setSelected(null);
      setJobId(undefined);
      setTimeline(undefined);
      setLibrary([]);
      setSearch(undefined);
      setServer('');
      setError(undefined);
      navigate('photos');
    } catch (reason) {
      if (removal) {
        reload();
        throw reason;
      }
      setError('mobile.connection.storage');
    } finally {
      setBusy(false);
    }
  }

  async function connect(serverUrl: string, signIn: SignIn) {
    const current = navigation.current;
    setBusy(true);
    setError(undefined);
    try {
      const result = await invoke<Timeline>('mobile_immich_connect', { serverUrl, ...signIn, restoring: false });
      setLibrary([]);
      setSearch(undefined);
      setSelected(null);
      setJobId(undefined);
      setUploadCard(undefined);
      setReceipt(undefined);
      setTimeline(result);
      if (result.connectionError) setError(connectionError(result.connectionError));
      setServer(result.serverUrl ?? serverUrl);
      if (navigation.current === current) navigate('photos');
    } catch (reason) {
      setError(connectionError(reason));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    void invoke<{ serverUrl: string; cached: Timeline | null } | null>('mobile_immich_profile')
      .then((saved) => {
        if (!active) return;
        if (saved) {
          setServer(saved.serverUrl);
          if (saved.cached) setTimeline(saved.cached);
        }
        setBusy(false);
      })
      .catch(() => {
        if (!active) return;
        setError('mobile.connection.storage');
        setBusy(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const interruptedScan = useRef<string | undefined>(undefined);
  const connectedScope = timeline?.offline ? undefined : timeline?.scope;
  const sessionId = timeline?.sessionId;
  useEffect(() => {
    if (!sessionId) return;
    let active = true;
    const stop = listen<string>('immich-catalog', ({ payload }) => {
      if (active && payload === sessionId)
        window.dispatchEvent(new CustomEvent('immich-indexed', { detail: { complete: false } }));
    });
    return () => {
      active = false;
      void stop.then((release) => release()).catch(() => {});
    };
  }, [sessionId]);
  useImmichSync(timeline);
  useEffect(() => {
    const stop = listen<string>('immich-expired', ({ payload }) => {
      setTimeline((current) =>
        current && current.sessionId === payload
          ? { ...current, offline: true, connectionError: 'unauthorized' }
          : current,
      );
    });
    return () => {
      void stop.then((release) => release()).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!connectedScope) return;
    let active = true;
    let running = false;
    let pending = false;
    async function scan() {
      if (running) {
        pending = true;
        return;
      }
      pending = false;
      running = true;
      let refreshed = performance.now();
      try {
        while (active) {
          const more = await invoke<boolean>('mobile_immich_scan', {
            scope: connectedScope,
            retry: interruptedScan.current === connectedScope,
          });
          if (!active || typeof more !== 'boolean') return;
          interruptedScan.current = undefined;
          if (!more || performance.now() - refreshed > 1500) {
            window.dispatchEvent(new CustomEvent('immich-indexed', { detail: { complete: !more, synced: !more } }));
            refreshed = performance.now();
          }
          if (!more) break;
        }
      } catch (reason) {
        if (!active) return;
        interruptedScan.current = connectedScope;
        if (reason === 'offline') window.dispatchEvent(new CustomEvent('immich-offline', { detail: connectedScope }));
      } finally {
        running = false;
        if (active && pending) void scan();
      }
    }
    function confirmed(event: Event) {
      if ((event as CustomEvent).detail === connectedScope) void scan();
    }
    void scan();
    window.addEventListener('irris-transfer-confirmed', confirmed);
    window.addEventListener('immich-resume', scan);
    return () => {
      active = false;
      window.removeEventListener('irris-transfer-confirmed', confirmed);
      window.removeEventListener('immich-resume', scan);
    };
  }, [connectedScope, sessionId]);

  const currentTimeline = useEffectEvent(() => timeline);
  useLayoutEffect(() => {
    if (!server || busy) return;
    let active = true;
    let running = false;
    let pending = false;
    let timer: number | undefined;
    let delay = 1500;
    let lastRetry = 0;

    function lost(event: Event) {
      const timeline = currentTimeline();
      if (!timeline || timeline.offline || (event instanceof CustomEvent && event.detail !== timeline.scope)) return;
      setTimeline((current) => current && { ...current, offline: true });
      if (!running && timer === undefined) retry();
    }

    function retry() {
      if (document.hidden) return;
      // A server can accept the connection but keep failing individual image requests.
      const now = performance.now();
      if (now - lastRetry > 90000) delay = 1500;
      lastRetry = now;
      timer = window.setTimeout(restore, pending ? 0 : delay);
      if (!pending) delay = Math.min(60000, delay * 2);
    }

    async function restore() {
      if (document.hidden || !active) return;
      if (running) {
        pending = true;
        return;
      }
      window.clearTimeout(timer);
      timer = undefined;
      pending = false;
      running = true;
      try {
        const result = await invoke<Timeline>('mobile_immich_connect', {
          serverUrl: server,
          restoring: true,
        });
        if (!active) return;
        const previous = currentTimeline();
        if (previous && result.scope !== previous.scope) return;
        setServer(result.serverUrl ?? server);
        setError(result.connectionError ? connectionError(result.connectionError) : undefined);
        if (!previous || previous.offline !== result.offline || result.connectionError !== previous.connectionError)
          setTimeline(result);
        else if (!result.offline) window.dispatchEvent(new Event('immich-resume'));
        if (result.offline && !result.connectionError) retry();
      } catch (reason) {
        if (!active) return;
        setError(connectionError(reason));
        if (reason === 'offline') retry();
      } finally {
        running = false;
      }
    }

    function resume(event: Event) {
      if (document.hidden) {
        window.clearTimeout(timer);
        return;
      }
      const current = currentTimeline();
      // Android also emits this when Wi-Fi becomes metered. An active session needs no reset.
      if (event.type === 'irris-network' && current && !current.offline) return;
      void restore();
    }
    if (!currentTimeline() || currentTimeline()?.offline) void restore();
    window.addEventListener('offline', lost);
    window.addEventListener('immich-offline', lost);
    window.addEventListener('online', resume);
    window.addEventListener('irris-network', resume);
    window.addEventListener('immich-retry', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener('offline', lost);
      window.removeEventListener('immich-offline', lost);
      window.removeEventListener('online', resume);
      window.removeEventListener('irris-network', resume);
      window.removeEventListener('immich-retry', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [server, busy]);

  useLayoutEffect(() => {
    const host = window as Window & { __handleAndroidBack?: () => boolean };
    function backOne() {
      const field = document.activeElement;
      if (
        (field instanceof HTMLInputElement ||
          field instanceof HTMLTextAreaElement ||
          (field instanceof HTMLElement && field.isContentEditable)) &&
        parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ime-bottom')) > 0
      ) {
        field.blur();
        return true;
      }
      if (menu) {
        setMenu(false);
        return true;
      }
      if (!window.dispatchEvent(new Event('mobile-back', { cancelable: true }))) return true;
      if (selected) setSelected(null);
      else if (page) back();
      else if (tab === 'search' && search) setSearch(undefined);
      else if (tab === 'albums' && library.length) backInLibrary();
      else if (tab !== 'photos') navigate('photos');
      else return false;
      return true;
    }
    host.__handleAndroidBack = () => {
      // The WebView may deliver several presses before the next animation frame.
      // Commit each destination and its Back listeners before handling the next.
      return flushSync(backOne);
    };
    return () => {
      delete host.__handleAndroidBack;
    };
  }, [menu, page, selected, tab, library, search]);

  useEffect(() => {
    void invoke<AppSettings>(Invokes.LoadSettings)
      .then((settings) => {
        useSettingsStore.getState().setAppSettings(settings);
        return i18n.changeLanguage(settings.language || navigator.language);
      })
      .catch(() => i18n.changeLanguage(navigator.language));
  }, [i18n]);

  const connectPrompt = (
    <div className="settings-group">
      <p>{t('mobile.disconnected')}</p>
      <button className="primary-button" onClick={() => openPage('settings')}>
        {t('video.gpuRenderer.openSettings')}
      </button>
    </div>
  );

  return (
    <main dir={i18n.dir()} className="app-screen flex h-full flex-col bg-canvas text-ink">
      <MobileNavigation.Provider
        value={{ openMenu: () => setMenu(true), openPage, notice: !!updates.notice || pending > 0 }}
      >
        <Transfers.Provider value={{ uploads, enqueue }}>
          {timeline && <ReplayFeedback key={timeline.scope} scope={timeline.scope} />}
          {receipt && receipt.owner === uploads && <TransferFeedback receipt={receipt} dismiss={dismissTransfer} />}
          <SelectionMode.Provider value={setSelecting}>
            <ImmichArchive timeline={timeline}>
              <EditPreviews.Provider value={recent.projects}><ImmichStacks timeline={timeline}>
                <section hidden={!showGrid} className="min-h-0 flex-1 overflow-y-auto">
                  <LocalLibrary
                    device={device}
                    timeline={timeline}
                    active={showGrid}
                    subset={
                      pages.includes('recent') && !album
                        ? {
                            key: 'recent',
                            header: <LibraryHeader title={t('library.navigator.views.recentlyEdited')} onBack={back} />,
                            editPreviews: recent.previews,
                            select: (items) => recentItems(recent.entries, items),
                          }
                        : album && {
                            key: album.id,
                            header: (
                              <>
                                <LibraryHeader title={album.title} onBack={back} />
                                {!device.albumImages.length && device.notice}
                              </>
                            ),
                            images: device.albumImages,
                            select: onlyLocal,
                          }
                    }
                    onUpload={uploads && enqueue}
                    localTarget={timeline && { scope: timeline.scope, published }}
                    selected={selected}
                    onSelect={setSelected}
                  />
                </section>
                <section
                  key={`library-${timeline?.scope}`}
                  hidden={!!page || tab !== 'albums'}
                  className="min-h-0 flex-1"
                >
                  <PhotoLibrary
                    view={view}
                    recent={{ count: recent.entries.length, open: () => openPage('recent') }}
                    device={{ title: deviceTitle, entries: device.entries, notice: device.notice, all: manageAlbums }}
                    timeline={timeline}
                    active={!page && tab === 'albums'}
                    pages={library}
                    open={(page) => setLibrary([...library, page])}
                    back={backInLibrary}
                  />
                </section>
                {timeline && (
                  <section
                    key={`search-${timeline.scope}`}
                    hidden={!!page || tab !== 'search'}
                    className="min-h-0 flex-1"
                  >
                    <ImmichSearch timeline={timeline} selection={search} onSelect={setSearch} />
                  </section>
                )}
              </ImmichStacks></EditPreviews.Provider>
            </ImmichArchive>
          </SelectionMode.Provider>
          {!timeline && tab === 'search' && !page && (
            <section className="min-h-0 flex-1 overflow-y-auto">
              <LibraryHeader title={t('mobile.search')} />
              {busy ? (
                <LoaderCircle
                  aria-label={t('immich.settings.working')}
                  className="mx-auto mt-12 animate-spin text-accent"
                />
              ) : (
                connectPrompt
              )}
            </section>
          )}
          {pages.includes('devices') && (
            <section hidden={page !== 'devices'} className="min-h-0 flex-1 overflow-y-auto">
              <LibraryHeader title={deviceTitle} onBack={back} />
              {device.manager}
            </section>
          )}
          {pages
            .filter((entry) => typeof entry === 'string' && entry !== 'devices' && entry !== 'recent')
            .map((entry) =>
              entry === 'upload' && uploads ? (
                <PhotoUpload key={uploads.scope} active={entry === page} back={back} initialCard={uploadCard} />
              ) : (
                <MenuScreen key={entry} page={entry} hidden={entry !== page} back={back}>
                  {entry === 'upload' &&
                    (!timeline ? (
                      connectPrompt
                    ) : loadFailed ? (
                      <button className="primary-button" onClick={reload}>
                        {t('mobile.album.storage')} · {t('ui.errors.retry')}
                      </button>
                    ) : (
                      <LoaderCircle className="mx-auto mt-12 animate-spin" />
                    ))}
                  {entry === 'open' && <OpenPhoto active={entry === page} />}
                  {entry === 'transfers' &&
                    (loadFailed ? (
                      <button className="primary-button" onClick={reload}>
                        {t('mobile.album.storage')} · {t('ui.errors.retry')}
                      </button>
                    ) : (
                      <UploadList
                        queue={uploads}
                        open={(id) => {
                          setJobId(id);
                          openPage('transfer');
                        }}
                      />
                    ))}
                  {entry === 'transfer' && transfer && uploads && (
                    <UploadDetails job={transfer} queue={uploads} close={back} photos={() => navigate('photos')} />
                  )}
                  {entry === 'account' && (
                    <ImmichProfile
                      browse={() => navigate('photos')}
                      key={timeline?.scope}
                      serverUrl={server}
                      timeline={timeline}
                      busy={busy}
                      error={error}
                      onConnect={connect}
                      onLogout={logout}
                      pending={pending}
                    />
                  )}
                  {entry === 'settings' && (
                    <>
                      <DisplaySettings view={view} setView={setView} />
                      <section className="settings-group">
                        <h2>{t('mobile.menu.connection')}</h2>
                        <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
                          <button
                            type="button"
                            className="min-h-touch w-full px-3 text-start"
                            aria-label={t('immich.settings.title')}
                            onClick={() => openPage('account')}
                          >
                            {t('immich.settings.title')}
                            <small className="block text-muted">{timeline?.userName ?? t('mobile.disconnected')}</small>
                          </button>
                          {uploads && (
                            <MobileDataSwitch
                              checked={uploads.mobile}
                              onChange={uploads.defaultMobile}
                              title={t('mobile.transfers.defaultMobile')}
                              hint={t('mobile.transfers.defaultHint')}
                            />
                          )}
                        </div>
                      </section>
                      <section className="settings-group">
                        <h2>{deviceTitle}</h2>
                        <div className="-mx-gutter">
                          <CollectionRow title={t('mobile.deviceAlbums.manage')} Icon={Images} open={manageAlbums} />
                        </div>
                      </section>
                      <MobileAiSettings />
                      <button
                        className="flex min-h-touch w-full items-center gap-3 px-gutter"
                        onClick={() => openPage('about')}
                      >
                        <Info />
                        {t('mobile.menu.about')}
                      </button>
                    </>
                  )}
                  {entry === 'help' && <Help />}
                  {entry === 'about' && (
                    <>
                      <section className="settings-group select-text">
                        <h2>
                          <Info />
                          {productName}
                        </h2>
                        <p>{t('library.splash.version', { version: import.meta.env.IRRIS_VERSION_NAME ?? version })}</p>
                        <p dir="ltr" className="text-sm text-muted">
                          {t('library.splash.brand') + ' ' + rapidRawVersion + ' · ' + rapidRawRevision.slice(0, 8)}
                        </p>
                      </section>
                      {updates.settings}
                    </>
                  )}
                </MenuScreen>
              ),
            )}
          {menu && (
            <AppMenu pending={pending} timeline={timeline} update={updates.notice} close={() => setMenu(false)} />
          )}
        </Transfers.Provider>
      </MobileNavigation.Provider>
      <nav hidden={selecting || page === 'transfer' || page === 'upload'} inert={!!selected} className="bottom-bar">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            aria-current={tab === id ? 'page' : undefined}
            onClick={() => {
              if (id === 'albums') setLibrary([]);
              navigate(id);
            }}
            className="group text-muted aria-[current=page]:text-ink"
          >
            <span className="bottom-bar-icon px-3 group-aria-[current=page]:border-marker">
              <Icon size={22} />
            </span>
            <span className="max-w-full [overflow-wrap:anywhere]">{t(label)}</span>
          </button>
        ))}
      </nav>
    </main>
  );
}
