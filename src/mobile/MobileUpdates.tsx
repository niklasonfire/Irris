import { invoke } from '@tauri-apps/api/core';
import { ArrowDownToLine, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readChannel, selectUpdate, type Channel, type Release } from './updates';

const preference = 'irris.updateChannel';
const channels = { stable: 'Stable', preview: 'Preview' };
type Index = { installed: number; versions: Release[] };
type Failure = 'network' | 'invalid' | 'permission' | 'installer';
type Phase = 'checking' | 'available' | 'downloading' | 'ready' | 'installing' | 'current';

export function useMobileUpdates() {
  const { t } = useTranslation();
  const [channel, setChannel] = useState(() => readChannel(localStorage.getItem(preference)));
  const [release, setRelease] = useState<Release>();
  const [phase, setPhase] = useState<Phase>('checking');
  const [failure, setFailure] = useState<Failure>();
  const [progress, setProgress] = useState(0);
  const started = useRef(false);
  const busy = phase === 'downloading' || phase === 'installing' || phase === 'checking';

  async function check(next: Channel) {
    setPhase('checking');
    setRelease(undefined);
    setFailure(undefined);
    try {
      const { versions, installed } = await invoke<Index>('mobile_update', { action: 'check' });
      const latest = selectUpdate(versions, installed, next);
      setRelease(latest);
      setPhase(latest ? 'available' : 'current');
    } catch {
      setPhase('available');
      setFailure('network');
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void check(channel);
  }, [channel]);

  async function download() {
    setFailure(undefined);
    setPhase('downloading');
    setProgress(0);
    const timer = window.setInterval(() => {
      void invoke<number>('mobile_update', { action: 'progress' })
        .then(setProgress)
        .catch(() => {});
    }, 350);
    try {
      const result = await invoke<'ready' | 'network' | 'invalid' | 'cancelled'>('mobile_update', {
        action: 'download',
        code: release?.code,
      });
      setPhase(result === 'ready' ? 'ready' : 'available');
      if (result === 'network' || result === 'invalid') setFailure(result);
    } catch {
      setPhase('available');
      setFailure('network');
    } finally {
      clearInterval(timer);
    }
  }

  async function install() {
    setFailure(undefined);
    setPhase('installing');
    try {
      const result = await invoke<'cancelled' | 'permission' | 'installed' | 'invalid'>('mobile_update', {
        action: 'install',
        code: release?.code,
      });
      if (result === 'installed') {
        setRelease(undefined);
        setPhase('current');
      } else {
        setPhase(result === 'invalid' ? 'available' : 'ready');
        if (result !== 'cancelled') setFailure(result);
      }
    } catch {
      setPhase('ready');
      setFailure('installer');
    }
  }

  const settings = (
    <section id="updates" className="mx-auto max-w-md space-y-3 px-gutter pb-6 text-sm">
      <h2 className="text-lg font-medium">{t('mobile.updates.title')}</h2>
      <div className="flex flex-wrap gap-2">
        {(['stable', 'preview'] as const).map((next) => (
          <button
            key={next}
            className="mode-button"
            aria-pressed={channel === next}
            disabled={busy}
            onClick={() => {
              localStorage.setItem(preference, next);
              setChannel(next);
              void check(next);
            }}
          >
            {channels[next]}
          </button>
        ))}
      </div>
      <button
        className="flex min-h-touch items-center gap-2 text-accent"
        disabled={busy}
        onClick={() => check(channel)}
      >
        {phase === 'checking' && <LoaderCircle className="animate-spin" size={18} />}
        {!release && failure ? t('ui.errors.retry') : t('settings.general.checkForUpdates')}
      </button>
      {phase === 'current' && <p role="status">{t('library.splash.latestVersion')}</p>}
      {failure && (
        <p role="alert" className="text-error">
          {t(`mobile.updates.${failure}`)}
        </p>
      )}
      {release && (
        <>
          <h3 className="font-medium" dir="ltr">
            {release.version}
          </h3>
          <div className="max-h-52 overflow-auto whitespace-pre-wrap text-muted [overflow-wrap:anywhere]" dir="auto">
            {release.notes}
          </div>
          {phase === 'downloading' ? (
            <div className="space-y-2">
              <progress max={100} value={progress} className="w-full accent-accent" />
              <p role="status">{t('library.status.downloading', { status: progress + '%' })}</p>
              <button
                className="mode-button"
                onClick={() => void invoke('mobile_update', { action: 'cancel' }).catch(() => {})}
              >
                {t('library.jobs.cancelDownload')}
              </button>
            </div>
          ) : (
            <button className="primary-button" disabled={busy} onClick={phase === 'available' ? download : install}>
              {busy && <LoaderCircle className="animate-spin" size={18} />}
              {phase !== 'available'
                ? t('mobile.updates.install')
                : failure
                  ? t('ui.errors.retry')
                  : t('mobile.updates.download')}
            </button>
          )}
        </>
      )}
    </section>
  );

  return { settings, notice: release && <ArrowDownToLine size={22} /> };
}
