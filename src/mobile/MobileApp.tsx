import { ImmichArchive, type Collection } from './ImmichArchive';
import { SelectionMode } from './ImmichSelection';
import { useMobileUpdates } from './MobileUpdates';
import { useImmichSync } from './immichMutations';
import { MobileAiSettings } from './MobileModels';
import { LoadingAnimationSettings } from './LoadingImage';
import { applyTheme, DEFAULT_THEME_ID } from '@rapidraw/utils/themes';
import ImmichSearch, { type SearchSelection } from './ImmichSearch';
import ImmichAlbums from './ImmichAlbums';
import type { Saved } from './ImmichViewer';
import LocalLibrary from './LocalLibrary';
import { PhotoImports } from './PhotoImports';
import { originalUploads, UploadList } from './OriginalUploads';
import {
  ImmichLibrary,
  LibraryHeader,
  ImmichStacks,
  ImmichProfile,
  connectionError,
  type Timeline,
  type ConnectionError,
} from './ImmichLibrary';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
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
  { id: 'albums', label: 'immich.section.albums', Icon: Library },
  { id: 'search', label: 'mobile.search', Icon: Search },
] as const;

type Tab = (typeof tabs)[number]['id'];

export default function MobileApp() {
  const { t, i18n } = useTranslation();
  const updates = useMobileUpdates();
  const [selecting, setSelecting] = useState(false);
  const [tab, setTab] = useState<Tab>('photos');
  const [selected, setSelected] = useState<string | null>(null);

  const [search, setSearch] = useState<SearchSelection>();
  const [collection, setCollection] = useState<Collection>();
  const [albumId, setAlbumId] = useState<string>();
  const [menu, setMenu] = useState(false);
  const [pages, setPages] = useState<MenuPage[]>([]);
  const page = pages.at(-1);
  const [server, setServer] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<ConnectionError>();
  const [timeline, setTimeline] = useState<Timeline>();
  const [importRevision, setImportRevision] = useState(0);
  const [uploads, setUploads] = useState<ReturnType<typeof originalUploads>>();
  if (uploads && uploads.scope !== timeline?.scope) setUploads(undefined);
  useEffect(() => uploads?.clear, [uploads]);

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

  function enqueue(paths: string[]) {
    if (!timeline) return;
    const queue = uploads ?? originalUploads({ scope: timeline.scope, published });
    setUploads(queue);
    void queue.add(paths);
    openPage('transfers');
  }

  function navigate(next: Tab) {
    navigation.current++;
    setPages([]);
    setTab(next);
    setCollection(undefined);
  }

  function openPage(next: MenuPage) {
    navigation.current++;
    setMenu(false);
    setPages((current) => [...current.filter((entry) => entry !== next), next]);
  }

  function back() {
    navigation.current++;
    setPages((current) => current.slice(0, -1));
  }

  async function logout() {
    setBusy(true);
    try {
      await invoke('mobile_immich_logout');
      setTimeline(undefined);
      setAlbumId(undefined);
      setSearch(undefined);
      setServer('');
      setError(undefined);
      navigate('photos');
    } catch {
      setError('mobile.connection.storage');
    } finally {
      setBusy(false);
    }
  }

  async function connect(serverUrl: string, apiKey: string) {
    const current = navigation.current;
    setBusy(true);
    setError(undefined);
    try {
      const result = await invoke<Timeline>('mobile_immich_connect', { serverUrl, apiKey, restoring: false });
      setAlbumId(undefined);
      setSearch(undefined);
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
  useImmichSync(timeline);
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
            window.dispatchEvent(new CustomEvent('immich-indexed', { detail: { complete: !more } }));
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
    void scan();
    window.addEventListener('immich-resume', scan);
    return () => {
      active = false;
      window.removeEventListener('immich-resume', scan);
    };
  }, [connectedScope]);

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
          apiKey: '',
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

  useEffect(() => {
    const host = window as Window & { __handleAndroidBack?: () => boolean };
    host.__handleAndroidBack = () => {
      if (menu) {
        setMenu(false);
        return true;
      }
      if (!window.dispatchEvent(new Event('mobile-back', { cancelable: true }))) return true;
      if (page) back();
      else if (selected) setSelected(null);
      else if (collection) setCollection(undefined);
      else if (tab === 'search' && search) setSearch(undefined);
      else if (tab === 'albums' && albumId) setAlbumId(undefined);
      else if (tab !== 'photos') navigate('photos');
      else return false;
      return true;
    };
    return () => {
      delete host.__handleAndroidBack;
    };
  }, [menu, page, selected, tab, albumId, search, collection]);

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
      <MobileNavigation.Provider value={{ openMenu: () => setMenu(true), openPage, notice: !!updates.notice }}>
        <SelectionMode.Provider value={setSelecting}>
          <ImmichArchive timeline={timeline}>
            <ImmichStacks timeline={timeline}>
              <section hidden={!!page || tab !== 'photos' || !!collection} className="min-h-0 flex-1 overflow-y-auto">
                <LocalLibrary
                  timeline={timeline}
                  active={!page && tab === 'photos' && !collection}
                  importRevision={importRevision}
                  onUpload={timeline && enqueue}
                  openCollection={setCollection}
                  localTarget={timeline && { scope: timeline.scope, published }}
                  selected={selected}
                  onSelect={setSelected}
                />
              </section>
              {timeline && (
                <>
                  {collection && (
                    <section key={collection + timeline.scope} hidden={!!page} className="min-h-0 flex-1">
                      <ImmichLibrary
                        timeline={timeline}
                        collection={collection}
                        header={
                          <LibraryHeader
                            title={t(collection === 'archive' ? 'mobile.organize.archive' : 'mobile.organize.trash')}
                            onBack={() => setCollection(undefined)}
                          />
                        }
                      />
                    </section>
                  )}
                  <section
                    key={`albums-${timeline.scope}`}
                    hidden={!!page || tab !== 'albums'}
                    className="min-h-0 flex-1"
                  >
                    <ImmichAlbums
                      timeline={timeline}
                      albumId={albumId}
                      onSelect={setAlbumId}
                      active={!page && tab === 'albums'}
                    />
                  </section>
                  <section
                    key={`search-${timeline.scope}`}
                    hidden={!!page || tab !== 'search'}
                    className="min-h-0 flex-1"
                  >
                    <ImmichSearch timeline={timeline} selection={search} onSelect={setSearch} />
                  </section>
                </>
              )}
            </ImmichStacks>
          </ImmichArchive>
        </SelectionMode.Provider>
        {!timeline && tab !== 'photos' && !page && (
          <section className="min-h-0 flex-1 overflow-y-auto">
            <LibraryHeader title={t(tab === 'search' ? 'mobile.search' : 'immich.section.albums')} />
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
        {pages.map((entry) => (
          <MenuScreen key={entry} page={entry} hidden={entry !== page} back={back}>
            {(entry === 'open' || entry === 'upload') &&
              (entry === 'upload' && !timeline ? (
                connectPrompt
              ) : (
                <PhotoImports
                  onImported={() => setImportRevision((n) => n + 1)}
                  close={back}
                  onUpload={timeline && enqueue}
                />
              ))}
            {entry === 'transfers' &&
              (uploads ? (
                <UploadList queue={uploads} close={back} />
              ) : (
                <p className="p-gutter text-muted">{t('library.jobs.empty')}</p>
              ))}
            {entry === 'settings' && (
              <>
                <LoadingAnimationSettings />
                <section className="settings-group">
                  <h2>{t('mobile.menu.connection')}</h2>
                  <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel">
                    <ImmichProfile
                      key={server}
                      serverUrl={server}
                      timeline={timeline}
                      busy={busy}
                      error={error}
                      onConnect={connect}
                      onLogout={logout}
                    />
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
        ))}
        {menu && <AppMenu timeline={timeline} update={updates.notice} close={() => setMenu(false)} />}
      </MobileNavigation.Provider>
      <nav hidden={selecting} inert={!!selected} className="bottom-bar">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            aria-current={tab === id ? 'page' : undefined}
            onClick={() => navigate(id)}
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
