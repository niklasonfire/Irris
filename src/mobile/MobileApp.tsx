import { useMobileUpdates } from './MobileUpdates';
import { MobileAiSettings } from './MobileModels';
import { applyTheme, DEFAULT_THEME_ID } from '@rapidraw/utils/themes';
import ImmichSearch, { type SearchSelection } from './ImmichSearch';
import ImmichAlbums from './ImmichAlbums';
import type { Saved } from './ImmichViewer';
import LocalLibrary from './LocalLibrary';
import { ImmichStacks, ImmichProfile, connectionError, type Timeline, type ConnectionError } from './ImmichLibrary';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import irrisIcon from '../assets/irris.svg';
import { productName } from '../../src-tauri/tauri.conf.json';
import { CircleUserRound, Images, LoaderCircle, Library, Search } from 'lucide-react';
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
  const [tab, setTab] = useState<Tab>('photos');
  const [selected, setSelected] = useState<string | null>(null);

  const [search, setSearch] = useState<SearchSelection>();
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

  async function connect(serverUrl: string, apiKey: string, restoring = false, previousScope = timeline?.scope) {
    const current = navigation.current;
    setBusy(true);
    setError(undefined);
    try {
      const result = await invoke<Timeline>('mobile_immich_connect', { serverUrl, apiKey, restoring });
      if (!restoring || previousScope !== result.scope) {
        setAlbumId(undefined);
        setSearch(undefined);
      }
      setTimeline(result);
      if (result.connectionError) setError(connectionError(result.connectionError));
      setServer(result.serverUrl);
      if (navigation.current === current && (!restoring || !current)) navigate('photos');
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
          void connect(saved.serverUrl, '', true, saved.cached?.scope);
        } else setBusy(false);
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

  const connectedScope = timeline?.offline ? undefined : timeline?.scope;
  useEffect(() => {
    if (!connectedScope) return;
    let active = true;
    let running = false;
    let retry = false;
    async function scan() {
      if (running) return;
      running = true;
      let refreshed = performance.now();
      try {
        while (active) {
          const more = await invoke<boolean>('mobile_immich_scan', { scope: connectedScope, retry });
          retry = false;
          if (!active || typeof more !== 'boolean') return;
          if (!more || performance.now() - refreshed > 1500) {
            window.dispatchEvent(new CustomEvent('immich-indexed', { detail: { complete: !more } }));
            refreshed = performance.now();
          }
          if (!more) break;
        }
      } catch {
        retry = true;
        // The last committed page remains available. Resume on connectivity or foreground changes.
      } finally {
        running = false;
      }
    }
    void scan();
    window.addEventListener('immich-resume', scan);
    return () => {
      active = false;
      window.removeEventListener('immich-resume', scan);
    };
  }, [connectedScope]);

  useEffect(() => {
    if (!timeline || busy) return;
    const { offline, serverUrl } = timeline;
    function resume() {
      if (offline) void connect(serverUrl, '', true);
      else window.dispatchEvent(new Event('immich-resume'));
    }
    function visible() {
      if (!document.hidden) resume();
    }
    window.addEventListener('online', resume);
    window.addEventListener('immich-retry', resume);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('online', resume);
      window.removeEventListener('immich-retry', resume);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [timeline, busy]);

  useEffect(() => {
    const host = window as Window & { __handleAndroidBack?: () => boolean };
    host.__handleAndroidBack = () => {
      if (!window.dispatchEvent(new Event('mobile-back', { cancelable: true }))) return true;
      if (profile) navigate(tab);
      else if (selected) setSelected(null);
      else if (tab === 'search' && search) setSearch(undefined);
      else if (tab === 'albums' && albumId) setAlbumId(undefined);
      else if (tab !== 'photos') navigate('photos');
      else return false;
      return true;
    };
    return () => {
      delete host.__handleAndroidBack;
    };
  }, [profile, selected, tab, albumId, search]);

  useEffect(() => {
    void invoke<AppSettings>(Invokes.LoadSettings)
      .then((settings) => {
        useSettingsStore.getState().setAppSettings(settings);
        return i18n.changeLanguage(settings.language || navigator.language);
      })
      .catch(() => i18n.changeLanguage(navigator.language));
  }, [i18n]);

  return (
    <main dir={i18n.dir()} className="flex h-full flex-col bg-canvas text-ink">
      <header className="flex min-h-14 items-center gap-2 px-gutter">
        <img src={irrisIcon} className="size-8" alt="" />
        <h1 className="me-auto text-lg font-medium">{productName}</h1>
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
          className="icon-button aria-pressed:bg-control aria-pressed:ring-1 aria-pressed:ring-inset"
          onClick={() => navigate(tab, !profile)}
        >
          <CircleUserRound size={26} />
        </button>
      </header>
      <ImmichStacks timeline={timeline}>
        <section hidden={profile || tab !== 'photos'} className="min-h-0 flex-1 overflow-y-auto">
          <LocalLibrary
            timeline={timeline}
            active={!profile && tab === 'photos'}
            localTarget={timeline && { scope: timeline.scope, published }}
            selected={selected}
            onSelect={setSelected}
          />
        </section>
        {timeline && (
          <>
            <section key={`albums-${timeline.scope}`} hidden={profile || tab !== 'albums'} className="min-h-0 flex-1">
              <ImmichAlbums
                timeline={timeline}
                albumId={albumId}
                onSelect={setAlbumId}
                active={!profile && tab === 'albums'}
              />
            </section>
            <section key={`search-${timeline.scope}`} hidden={profile || tab !== 'search'} className="min-h-0 flex-1">
              <ImmichSearch timeline={timeline} selection={search} onSelect={setSearch} />
            </section>
          </>
        )}
      </ImmichStacks>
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
          {profile && <MobileAiSettings />}
          {profile && updates.settings}
        </section>
      )}
      <nav inert={!!selected} className="grid shrink-0 grid-cols-3 border-t border-line bg-panel py-1">
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            aria-current={!profile && tab === id ? 'page' : undefined}
            onClick={() => navigate(id)}
            className="group flex min-h-14 flex-col items-center justify-center gap-1 text-xs font-medium text-muted aria-[current=page]:text-ink"
          >
            <span className="border-b-2 border-transparent px-3 py-1 group-aria-[current=page]:border-marker">
              <Icon size={22} />
            </span>
            <span className="max-w-full [overflow-wrap:anywhere]">{t(label)}</span>
          </button>
        ))}
      </nav>
    </main>
  );
}
