import { AccountRemoval, type RemovalReview } from './AccountRemoval';
import { EditConflicts } from './ImmichConflict';
import { RatingConflict } from './MatchInfo';
import { usePendingChanges } from './immichMutations';
import { OAuthButton } from './OAuthButton';
import { formatBytes } from '@rapidraw/utils/formatBytes';
import { invoke } from '@tauri-apps/api/core';
import { ArrowUpDown, CloudCheck, CloudOff, LoaderCircle, LogOut, Trash2 } from 'lucide-react';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Timeline, ConnectionError } from './ImmichLibrary';
import { Thumbnail } from './ImmichThumbnail';
import MobileDiagnostics from './MobileDiagnostics';
import { MobileNavigation } from './MobileNavigation';

export interface SignIn {
  expectedScope?: string;
  email?: string;
  password?: string;
  oauthAttempt?: string;
}
interface Features {
  passwordLogin: boolean;
  oauth: boolean;
}

interface ProfileProps {
  serverUrl: string;
  timeline?: Timeline;
  error?: ConnectionError;
  busy: boolean;
  onConnect: (serverUrl: string, signIn: SignIn) => void;
  onLogout: (removal?: RemovalReview) => Promise<void>;
  pending: number;
  browse: () => void;
}

export function ImmichProfile({
  serverUrl,
  timeline,
  error,
  busy,
  onConnect,
  onLogout,
  pending,
  browse,
}: ProfileProps) {
  const { t } = useTranslation();
  const { openPage } = useContext(MobileNavigation)!;
  const [address, setAddress] = useState(serverUrl);
  const [progress, setProgress] = useState<{ complete: boolean; count: number }>();
  useEffect(() => {
    if (!timeline) return;
    let version = 0;
    const update = () => {
      const current = ++version;
      void invoke<{ complete: boolean; count: number }>('mobile_immich_catalog', { scope: timeline.scope })
        .then((result) => {
          if (version === current && typeof result?.complete === 'boolean') setProgress(result);
        })
        .catch(() => {});
    };
    update();
    window.addEventListener('immich-indexed', update);
    return () => {
      version++;
      window.removeEventListener('immich-indexed', update);
    };
  }, [timeline]);
  const work = usePendingChanges(timeline?.scope ?? '');
  const expired = !!timeline?.connectionError;
  const [removing, setRemoving] = useState(false);
  const [same, setSame] = useState(false);
  const [editing, setEditing] = useState(!timeline);
  const [methods, setMethods] = useState<Features>();
  const [failed, setFailed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const request = useRef(0);
  const inputStyle =
    'mt-2 block min-h-touch w-full rounded-control border border-line bg-panel px-3 text-base text-ink focus:border-ink';
  async function check() {
    const current = ++request.current;
    setChecking(true);
    setFailed(false);
    try {
      const result = await invoke<Features>('mobile_immich_features', { serverUrl: address.trim() });
      if (current === request.current) {
        setMethods(result);
        setFailed(!result.passwordLogin && !result.oauth);
      }
    } catch {
      if (current === request.current) setFailed(true);
    } finally {
      if (current === request.current) setChecking(false);
    }
  }
  return (
    <>
      {timeline && (
        <div className="relative flex min-h-48 flex-col justify-end overflow-hidden bg-panel p-gutter text-white landscape:min-h-20 landscape:py-2">
          {timeline.items[0] && (
            <div className="absolute inset-x-0 top-1/2 -translate-y-1/2">
              <Thumbnail scope={timeline.scope} photo={timeline.items[0]} />
            </div>
          )}
          <div className="absolute inset-0 bg-linear-to-b from-transparent to-black/90" />
          <h2 className="relative text-2xl font-bold landscape:text-lg">
            {t(
              expired
                ? 'mobile.connection.expired'
                : timeline.offline
                  ? 'immich.sync.offline'
                  : progress?.complete === false
                    ? 'mobile.connection.syncing'
                    : 'mobile.connection.connected',
            )}
          </h2>
          <p className="relative mt-2 text-sm [overflow-wrap:anywhere] landscape:mt-0">
            {timeline.userName} · {serverUrl.replace(/^https?:\/\//, '')}
          </p>
        </div>
      )}
      <div className="flex flex-col gap-3 p-gutter">
        {timeline && !editing && (
          <>
            {expired ? (
              <>
                <div className="flex items-start gap-3 rounded-lg bg-marker/10 p-4 text-sm">
                  <CloudOff className="shrink-0 text-marker" />
                  <p>{t('mobile.connection.expireHint')}</p>
                </div>
              </>
            ) : progress?.complete === false ? (
              <section className="flex flex-col gap-3">
                <div className="flex flex-wrap justify-between gap-2">
                  <span>{t('mobile.connection.catalog')}</span>
                  <b>{t('mobile.connection.checked', { number: progress.count })}</b>
                </div>
                {!timeline.offline && (
                  <progress className="h-2 w-full accent-marker" aria-label={t('mobile.connection.catalog')} />
                )}
                <p className="text-sm text-muted">{t('mobile.connection.syncHint')}</p>
              </section>
            ) : (
              <div className="flex items-center gap-3 rounded-lg bg-green-400/10 p-3">
                {timeline.offline ? <CloudOff /> : <CloudCheck className="text-green-300" />}
                <span>
                  {t(
                    timeline.offline
                      ? 'immich.sync.offline'
                      : progress?.complete
                        ? 'mobile.connection.current'
                        : 'mobile.connection.syncing',
                  )}
                  {progress && (
                    <small className="block text-muted">
                      {t('mobile.connection.checked', { number: progress.count })}
                    </small>
                  )}
                </span>
              </div>
            )}
            <button className="flex min-h-touch items-center gap-3 text-start" onClick={() => openPage('transfers')}>
              <ArrowUpDown />
              <span>
                {t('mobile.menu.transfers')}
                <small className="block text-muted">{t('mobile.connection.pending', { number: pending })}</small>
              </span>
            </button>
            <EditConflicts key={timeline.scope} scope={timeline.scope}>
              {work.length > 0 &&
                work.map((change) =>
                  change.action === 'rating' && change.conflict !== undefined ? (
                    <RatingConflict key={change.assetId} change={change} account />
                  ) : (
                    <div
                      key={JSON.stringify([change.action, change.assetId, change.target])}
                      className="flex min-h-touch items-center gap-3 py-2"
                    >
                      <CloudOff className="shrink-0" size={22} />
                      <div className="min-w-0">
                        {t(
                          change.action === 'rating'
                            ? 'mobile.connection.waitingRating'
                            : change.action === 'favorite'
                              ? 'mobile.connection.waitingFavorite'
                              : change.action === 'archive'
                                ? 'mobile.connection.waitingArchive'
                                : 'mobile.connection.waitingAlbum',
                        )}
                        <small className="block truncate text-muted">
                          {change.photo?.originalFileName ?? change.assetId}
                        </small>
                      </div>
                    </div>
                  ),
                )}
            </EditConflicts>
            <button
              type="button"
              className="flex min-h-touch items-center gap-3 border-t border-line py-3 text-start"
              disabled={busy}
              aria-label={t('settings.processing.ai.cloud.signedIn.logout')}
              onClick={() => void onLogout()}
            >
              <LogOut aria-hidden="true" />
              <span>
                {t('settings.processing.ai.cloud.signedIn.logout')}
                <small className="block text-muted">{t('mobile.connection.signOutHint')}</small>
              </span>
            </button>
            <button
              type="button"
              className="flex min-h-touch items-center gap-3 text-start text-error"
              aria-label={t('mobile.removal.title')}
              disabled={busy}
              onClick={() => setRemoving(true)}
            >
              <Trash2 className="shrink-0" />
              <span>
                {t('mobile.removal.title')}
                <small className="block text-muted">{t('mobile.removal.here')}</small>
              </span>
            </button>
            {removing && <AccountRemoval key={timeline.sessionId} timeline={timeline} close={() => setRemoving(false)} remove={onLogout} />}
            <button
              type="button"
              className="min-h-touch text-start text-accent"
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              {t('mobile.connection.switchAccount')}
            </button>
          </>
        )}
        {editing && (
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (waiting || busy) return;
              if (!methods) return void check();
              if (!methods.passwordLogin) return;
              const data = new FormData(event.currentTarget);
              const password = event.currentTarget.elements.namedItem('password') as HTMLInputElement;
              password.value = '';
              onConnect(address.trim(), {
                expectedScope: same ? timeline?.scope : undefined,
                email: String(data.get('email')).trim(),
                password: String(data.get('password')),
              });
            }}
          >
            <label>
              {t('immich.settings.serverUrl')}
              <input
                required
                disabled={busy || same || waiting}
                type="url"
                dir="ltr"
                autoCapitalize="none"
                spellCheck={false}
                value={address}
                onChange={(event) => {
                  request.current++;
                  setChecking(false);
                  setMethods(undefined);
                  setFailed(false);
                  setAddress(event.target.value);
                }}
                className={inputStyle}
              />
            </label>
            {methods?.passwordLogin && (
              <>
                <label>
                  {t('mobile.connection.email')}
                  <input
                    type="email"
                    name="email"
                    required
                    disabled={busy}
                    autoComplete="username"
                    dir="ltr"
                    className={inputStyle}
                  />
                </label>
                <label>
                  {t('mobile.connection.password')}
                  <input
                    type="password"
                    name="password"
                    required
                    disabled={busy}
                    autoComplete="off"
                    dir="ltr"
                    className={inputStyle}
                  />
                </label>
              </>
            )}
            {(!methods || methods.passwordLogin) && (
              <button
                disabled={busy || checking || waiting}
                className="primary-button w-full bg-marker text-canvas disabled:opacity-45"
              >
                {busy || checking ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  t(methods ? 'mobile.connection.login' : 'mobile.connection.next')
                )}
              </button>
            )}
            {methods?.oauth && (
              <OAuthButton
                address={address.trim()}
                expectedScope={same ? timeline?.scope : undefined}
                busy={busy}
                onConnect={onConnect}
                setWaiting={setWaiting}
              />
            )}
          </form>
        )}
        {(failed || (error && (!expired || editing))) && (
          <p role="alert" className="text-error">
            {t(error ?? 'immich.section.error')}
          </p>
        )}
        {timeline && <OriginalCache key={timeline.scope} scope={timeline.scope} />}
        <MobileDiagnostics />
      </div>
      {timeline && !editing && (expired || progress?.complete === false) && (
        <div className="sticky bottom-0 z-10 border-t border-line bg-panel p-gutter">
          {expired ? (
            <button
              className="primary-button w-full bg-marker text-canvas disabled:opacity-45"
              disabled={busy}
              onClick={() => {
                setSame(true);
                setEditing(true);
                void check();
              }}
            >
              {t('mobile.connection.again')}
            </button>
          ) : (
            <button className="primary-button w-full bg-marker text-canvas disabled:opacity-45" onClick={browse}>
              {t('mobile.connection.browse')}
            </button>
          )}
        </div>
      )}
    </>
  );
}
interface Cache {
  limit: number;
  bytes: number;
}

function OriginalCache({ scope }: { scope: string }) {
  const { t } = useTranslation();
  const [cache, setCache] = useState<Cache>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const update = useCallback(
    async (limit?: number, clear = false) => {
      setBusy(true);
      setFailed(false);
      try {
        setCache(await invoke<Cache>('mobile_immich_cache', { scope, limit, clear }));
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    },
    [scope],
  );
  useEffect(() => {
    void update();
  }, [update]);
  return (
    <fieldset disabled={busy} className="border-t border-line py-3 text-muted">
      <p>{t('settings.data.storage.immichDesc')}</p>
      {cache && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label>
            {t('settings.data.limit')}{' '}
            <select
              className="min-h-touch bg-sheet p-2"
              value={cache.limit}
              onChange={(event) => void update(Number(event.target.value))}
            >
              {Array.from(new Set([1, 2, 5, 10, 20, 50, 100, cache.limit]))
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>
                    {n} {t('export.bytes.gb')}
                  </option>
                ))}
            </select>
          </label>
          <button type="button" className="min-h-touch text-accent" onClick={() => void update(undefined, true)}>
            {t('settings.data.clear')} · {formatBytes(cache.bytes, t, 1)}
          </button>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-error">
          {t('mobile.editor.saveFailed')}
        </p>
      )}
    </fieldset>
  );
}
