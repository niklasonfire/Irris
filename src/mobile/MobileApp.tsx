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
import irrisIcon from '../assets/irris.svg';
import { productName, version } from '../../src-tauri/tauri.conf.json';
import { version as rapidRawVersion } from '../../.rapidraw/src-tauri/tauri.conf.json';
import rapidRawRevision from '../../.rapidraw/.source-revision?raw';
import { CircleUserRound, Images, Info, LoaderCircle, Library, Search } from 'lucide-react';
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
  const [profile, setProfile] = useState(false);
  const [server, setServer] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<ConnectionError>();
  const [timeline, setTimeline] = useState<Timeline>();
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

  function navigate(next: Tab, showProfile = false) {
    navigation.current++;
    setProfile(showProfile);
    setTab(next);
    if (!showProfile) setCollection(undefined);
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
      if (!window.dispatchEvent(new Event('mobile-back', { cancelable: true }))) return true;
      if (profile) navigate(tab);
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
  }, [profile, selected, tab, albumId, search, collection]);

  useEffect(() => {
    void invoke<AppSettings>(Invokes.LoadSettings)
      .then((settings) => {
        useSettingsStore.getState().setAppSettings(settings);
        return i18n.changeLanguage(settings.language || navigator.language);
      })
      .catch(() => i18n.changeLanguage(navigator.language));
  }, [i18n]);

  return (
    <main dir={i18n.dir()} className="app-screen flex h-full flex-col bg-canvas text-ink">
      <header hidden={selecting} className="screen-header ps-gutter">
        <img src={irrisIcon} className="size-8" alt="" />
        <h1 className="me-auto">{productName}</h1>
        {updates.notice && !profile && !selected && (
          <button
            className="icon-button text-accent"
            aria-label={t('library.splash.newVersionAvailable')}
            onClick={() => {
              navigate(tab, true);
              requestAnimationFrame(() => document.getElementById('updates')?.scrollIntoView());
            }}
          >
            {updates.notice}
          </button>
        )}
        <button
          aria-label={t('immich.settings.title')}
          aria-pressed={profile}
          disabled={!!selected}
          className="icon-button"
          onClick={() => navigate(tab, !profile)}
        >
          <CircleUserRound />
        </button>
      </header>
      <SelectionMode.Provider value={setSelecting}>
        <ImmichArchive timeline={timeline}>
          <ImmichStacks timeline={timeline}>
            <section hidden={profile || tab !== 'photos' || !!collection} className="min-h-0 flex-1 overflow-y-auto">
              <LocalLibrary
                timeline={timeline}
                active={!profile && tab === 'photos' && !collection}
                openCollection={setCollection}
                localTarget={timeline && { scope: timeline.scope, published }}
                selected={selected}
                onSelect={setSelected}
              />
            </section>
            {timeline && (
              <>
                {collection && (
                  <section key={collection + timeline.scope} hidden={profile} className="min-h-0 flex-1">
                    <ImmichLibrary
                      timeline={timeline}
                      collection={collection}
                      header={(select) => (
                        <LibraryHeader
                          title={t(collection === 'archive' ? 'mobile.organize.archive' : 'mobile.organize.trash')}
                          onBack={() => setCollection(undefined)}
                        >
                          {select}
                        </LibraryHeader>
                      )}
                    />
                  </section>
                )}
                <section
                  key={`albums-${timeline.scope}`}
                  hidden={profile || tab !== 'albums'}
                  className="min-h-0 flex-1"
                >
                  <ImmichAlbums
                    timeline={timeline}
                    albumId={albumId}
                    onSelect={setAlbumId}
                    active={!profile && tab === 'albums'}
                  />
                </section>
                <section
                  key={`search-${timeline.scope}`}
                  hidden={profile || tab !== 'search'}
                  className="min-h-0 flex-1"
                >
                  <ImmichSearch timeline={timeline} selection={search} onSelect={setSearch} />
                </section>
              </>
            )}
          </ImmichStacks>
        </ImmichArchive>
      </SelectionMode.Provider>
      {(profile || (!timeline && tab !== 'photos')) && (
        <section className="min-h-0 flex-1 overflow-y-auto">
          {busy && !profile ? (
            <LoaderCircle
              aria-label={t('immich.settings.working')}
              className="mx-auto mt-12 animate-spin text-accent"
            />
          ) : (
            <ImmichProfile
              key={server}
              serverUrl={server}
              timeline={timeline}
              busy={busy}
              error={error}
              onConnect={connect}
              onLocal={() => navigate('photos')}
            />
          )}
          {server && (
            <button type="button" className="min-h-touch w-full text-accent" disabled={busy} onClick={logout}>
              {t('settings.processing.ai.cloud.signedIn.logout')}
            </button>
          )}
          {profile && <LoadingAnimationSettings />}
          {profile && <MobileAiSettings />}
          {profile && updates.settings}
          {profile && (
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
          )}
        </section>
      )}
      <nav hidden={selecting} inert={!!selected} className="bottom-bar">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            aria-current={!profile && tab === id ? 'page' : undefined}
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
