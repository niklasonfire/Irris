import { invoke } from '@tauri-apps/api/core';
import {
  ArrowUpDown,
  CloudOff,
  HardDrive,
  ImageDown,
  LoaderCircle,
  SlidersHorizontal,
  TriangleAlert,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MatchScreen } from './MatchInfo';
import { pendingProjects } from './ImmichConflict';
import type { Timeline } from './ImmichLibrary';
import { discardChanges, pendingChanges } from './immichMutations';
import { discardTransfers, transferWork } from './useUploads';
import { discardRecentEdits } from './recentEdits';
import { discardAccountImages } from './thumbnailQueue';

async function review({ scope, sessionId }: Pick<Timeline, 'scope' | 'sessionId'>) {
  const [changes, projects, transfers] = await Promise.all([
    pendingChanges(scope),
    pendingProjects(scope),
    transferWork(scope),
  ]);
  return { scope, sessionId, changes, projects, transfers };
}

export type RemovalReview = Awaited<ReturnType<typeof review>>;

export async function removeAccount(timeline: Timeline, expected: RemovalReview) {
  const current = await review(timeline);
  if (JSON.stringify(current) !== JSON.stringify(expected)) throw 'changed';
  const { scope, sessionId, changes, projects, transfers } = current;
  // Android needs the active session to stop its worker and discard staged files.
  await discardTransfers(scope, transfers);
  await discardChanges(scope, changes);
  await discardRecentEdits(scope);
  await invoke('mobile_immich_logout', { removal: { scope, sessionId, projects } });
  discardAccountImages(scope);
}

export function AccountRemoval({
  timeline,
  close,
  remove,
}: {
  timeline: Timeline;
  close: () => void;
  remove: (expected: RemovalReview) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [work, setWork] = useState<RemovalReview>();
  const [confirm, setConfirm] = useState(false);
  const [copies, setCopies] = useState(false);
  const [failure, setFailure] = useState('');
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);

  const { scope, sessionId } = timeline;
  useEffect(() => {
    let active = true;
    void review({ scope, sessionId })
      .then((result) => {
        if (active) setWork(result);
      })
      .catch(() => {
        if (active) setFailure(t('mobile.removal.failed'));
      });
    return () => {
      active = false;
    };
  }, [scope, sessionId, version, t]);

  const items = (
    [
      ['changes', CloudOff, work?.changes.length],
      ['projects', SlidersHorizontal, work?.projects.length],
      ['exports', ImageDown, work?.projects.reduce((sum, p) => sum + p.outputs, 0)],
      ['jobs', ArrowUpDown, work?.transfers.jobs],
      ['copies', HardDrive, work?.transfers.copies],
    ] as const
  ).filter(([, , count]) => !!count);
  const risk = items.length > 0;
  function show(next: boolean) {
    setCopies(false);
    setConfirm(next);
    setFailure('');
    scroll.current?.parentElement?.scrollTo(0, 0);
  }
  function back() {
    if (busy) return;
    if (confirm) show(false);
    else close();
  }
  async function erase() {
    if (busy || !work || (work.transfers.copies && !copies)) return;
    setBusy(true);
    try {
      await remove(work);
    } catch (reason) {
      show(false);
      setWork(undefined);
      setFailure(t(reason === 'changed' ? 'mobile.removal.changed' : 'mobile.removal.failed'));
      setVersion((value) => value + 1);
      setBusy(false);
    }
  }
  const action = 'primary-button w-full text-base disabled:opacity-45';
  return (
    <MatchScreen
      title={t(confirm ? 'mobile.removal.final' : 'mobile.removal.title')}
      close={back}
      footer={
        <>
          {failure && (
            <p role="alert" className="text-error">
              {failure}
            </p>
          )}
          {confirm ? (
            <>
              <button className={action} disabled={busy} onClick={back}>
                {t('video.nesting.back')}
              </button>
              <button
                className={action + ' bg-error text-canvas'}
                disabled={busy || (!!work?.transfers.copies && !copies)}
                onClick={() => void erase()}
              >
                {busy && <LoaderCircle className="shrink-0 animate-spin" />}
                {t(risk ? 'mobile.removal.confirm' : 'mobile.removal.title')}
              </button>
            </>
          ) : work ? (
            <>
              {risk && (
                <button className={action + ' bg-marker text-canvas'} onClick={close}>
                  {t('mobile.removal.see')}
                </button>
              )}
              <button className={action + ' text-error'} onClick={() => show(true)}>
                {t(risk ? 'mobile.removal.review' : 'mobile.removal.check')}
              </button>
            </>
          ) : failure ? (
            <button
              className={action}
              onClick={() => {
                setFailure('');
                setVersion((value) => value + 1);
              }}
            >
              {t('mobile.removal.retry')}
            </button>
          ) : (
            <LoaderCircle className="mx-auto animate-spin" />
          )}
        </>
      }
    >
      <div ref={scroll} className="mx-auto flex max-w-xl flex-col gap-3 p-gutter">
        <h3 className="text-lg font-bold">
          {confirm ? t('mobile.removal.question', { name: timeline.userName }) : t('mobile.removal.what')}
        </h3>
        <p className="text-muted">{t(confirm && risk ? 'mobile.removal.warning' : 'mobile.removal.effect')}</p>
        <p>{t('mobile.removal.safe')}</p>
        {risk && (
          <>
            <h4 className="font-semibold">{t(confirm ? 'mobile.removal.discard' : 'mobile.removal.first')}</h4>
            <dl>
              {items.map(([key, Icon, count]) => (
                <div key={key} className="flex min-h-touch items-center gap-3 py-1">
                  <Icon className="shrink-0" size={22} />
                  <dt className="grow">{t(`mobile.removal.${key}`)}</dt>
                  <dd className="font-semibold text-marker">{count}</dd>
                </div>
              ))}
            </dl>
            {!confirm && (
              <div className="flex items-start gap-3 rounded-lg bg-marker/10 p-4 text-sm">
                <TriangleAlert className="shrink-0 text-marker" />
                <p>
                  <strong className="mb-1 block">{t('mobile.removal.blocked')}</strong>
                  {t('mobile.removal.resolve')}
                </p>
              </div>
            )}
            {confirm && !!work?.transfers.copies && (
              <label className="flex min-h-touch items-center gap-3 py-2">
                <input
                  type="checkbox"
                  className="size-6 shrink-0 accent-marker"
                  checked={copies}
                  disabled={busy}
                  onChange={(event) => setCopies(event.target.checked)}
                />
                {t('mobile.removal.copyConsent', { number: work.transfers.copies })}
              </label>
            )}
          </>
        )}
      </div>
    </MatchScreen>
  );
}
