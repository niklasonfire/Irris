import { formatBytes } from '@rapidraw/utils/formatBytes';
import {
  ArrowUpDown,
  Check,
  CheckCheck,
  ChevronRight,
  CloudCheck,
  FileImage,
  createLucideIcon,
  Pause,
  Play,
  TriangleAlert,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { createContext, useContext, useState, useRef, useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { checkSourceFile, pickUploadSource, sourceFiles } from './uploadSource';
import { ActionMenu } from './ImmichActionUI';
import { AlbumTargetPicker } from './AlbumPicker';
import { connectionMessage } from './immichMutations';
import { SettingSwitch } from './SettingSwitch';
import { MobileNavigation } from './MobileNavigation';
import type { Queue } from './useUploads';
import {
  assignments,
  remainingAssignments,
  canRemoveCopies,
  ownsCopies,
  canForget,
  confirmed,
  copied,
  jobDone,
  needsCard,
  needsCopy,
  type TransferOptions,
  type UploadItem,
  type UploadJob,
} from './uploadQueue';

export const SdCard = createLucideIcon('SdCard', [
  ['path', { d: 'M5 8 11 2h7a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1Z', key: 'card' }],
  ['path', { d: 'M10 7v1m3-3v3m3-3v3M5 17h14', key: 'contacts' }],
]);

export const Transfers = createContext<{
  uploads?: Queue;
  enqueue: (paths: string[], options?: TransferOptions) => Promise<boolean>;
} | null>(null);

export const useTransfers = () => useContext(Transfers)!;

export function MobileDataSwitch({
  checked,
  onChange,
  title,
  hint,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  title?: string;
  hint?: string;
}) {
  const { t } = useTranslation();
  return (
    <SettingSwitch checked={checked} onChange={onChange} title={title ?? t('mobile.transfers.mobile')} hint={hint} />
  );
}

function Cover({ src, large }: { src?: string; large?: boolean }) {
  return (
    <span
      className={`grid shrink-0 place-items-center overflow-hidden rounded-md bg-control text-muted ${large ? 'size-[62px]' : 'size-12'}`}
    >
      {src ? <img alt="" src={src} className="size-full object-cover" /> : <FileImage />}
    </span>
  );
}

export function TransferSummary({
  paths,
  options,
  target,
}: {
  paths: string[];
  options: TransferOptions;
  target?: string;
}) {
  const { t } = useTranslation();
  const bytes = paths.reduce((sum, path) => sum + (options.files?.[path]?.size ?? NaN), 0);
  return (
    <div className="flex items-center gap-3.5 [overflow-wrap:anywhere]">
      <Cover src={options.cover} large />
      <div className="min-w-0">
        <h3 className="font-bold">
          {t(paths.length === 1 ? 'mobile.transfers.file' : 'mobile.transfers.files', { number: paths.length })}
          {Number.isFinite(bytes) && ' · ' + formatBytes(bytes, t, 0)}
        </h3>
        <small className="block text-sm text-muted">{options.source ?? t('mobile.compare.device')}</small>
        {target && <small className="block text-sm text-muted">{target}</small>}
      </div>
    </div>
  );
}

export function TransferNote({
  Icon,
  title,
  detail,
  tone,
}: {
  Icon: LucideIcon;
  title: string;
  detail?: ReactNode;
  tone?: 'success' | 'warn' | 'error';
}) {
  const style =
    tone === 'success'
      ? 'bg-[#192820] text-[#c5f8d2]'
      : tone === 'warn'
        ? 'bg-[#2f2818] text-[#ffe993]'
        : tone === 'error'
          ? 'bg-[#332020] text-error'
          : 'bg-control';
  return (
    <div className={`flex items-start gap-2.5 rounded-[8px] p-[13px] text-[0.854rem] leading-[1.45] ${style}`}>
      <Icon className="size-5 shrink-0" />
      <div className="min-w-0">
        {title}
        {detail && (
          <div className={`mt-1 text-sm ${tone === 'success' ? 'text-[#b6d6c1]' : 'text-muted'}`}>{detail}</div>
        )}
      </div>
    </div>
  );
}

function status(job: UploadJob, queue: Queue) {
  if (queue.storageError) return 'mobile.album.storage';
  if (job.cancelled) return 'mobile.transfers.cancelled';
  if (jobDone(job) && job.excluded?.length) return 'mobile.transfers.withExclusions';
  if (jobDone(job)) return 'mobile.transfers.done';
  if (assignments(job).some((album) => !!album.error)) return 'mobile.album.failed';
  if (job.paused) return 'library.aiJobs.pausedItem';
  if (needsCard(job) && queue.access(job)) return 'mobile.transfers.missing';
  if (needsCopy(job)) {
    if (job.items.some((item) => !copied(item) && (item.verifying || item.status !== 'failed'))) {
      return 'mobile.cardCopy.copying';
    }
    if (job.items.some((item) => item.error === 'source')) return 'mobile.transfers.missing';
    return 'mobile.cardCopy.failed';
  }
  if (
    job.items.some((item) => !confirmed(item)) &&
    !job.items.some((item) => item.status === 'queued' || item.status === 'uploading')
  ) {
    if (job.card && job.items.some((item) => item.error === 'source')) return 'mobile.transfers.missing';
    if (job.stage && job.items.some((item) => !item.copy && !confirmed(item))) return 'mobile.cardCopy.failed';
    return job.items.filter((item) => item.status === 'failed').length === 1
      ? 'mobile.transfers.failed'
      : 'mobile.transfers.error';
  }
  if (queue.network === 'offline' && (!job.stage || job.mobile)) return 'mobile.disconnected';
  if (!job.mobile && queue.network !== 'wifi') return 'mobile.transfers.wait';
  return job.items.every(confirmed) ? 'mobile.albumTarget.assign' : 'mobile.transfers.uploading';
}

const action = 'primary-button w-full rounded-md text-[0.9375rem] font-semibold';

export function UploadList({ queue, open }: { queue?: Queue; open: (id: string) => void }) {
  const { t } = useTranslation();
  const { openPage } = useContext(MobileNavigation)!;
  const jobs = queue?.jobs() ?? [];
  if (!queue || !jobs.length)
    return (
      <div className="px-gutter [overflow-wrap:anywhere]">
        <div className="grid justify-items-center gap-3 px-gutter py-16 text-center">
          <ArrowUpDown size={40} className="text-muted" />
          <h2 className="text-lg font-semibold">{t('mobile.transfers.empty')}</h2>
          <p className="text-sm text-muted">{t('mobile.transfers.emptyHint')}</p>
        </div>
        <button className={`${action} bg-marker text-canvas`} onClick={() => openPage('upload')}>
          {t('mobile.menu.upload')}
        </button>
      </div>
    );
  return (
    <div className="px-gutter [overflow-wrap:anywhere]">
      {jobs.toReversed().map((job) => (
        <button
          key={job.id}
          className="flex min-h-14 w-full items-center gap-3.5 py-3 text-start text-[0.94rem]"
          onClick={() => open(job.id)}
        >
          <Cover src={job.cover} />
          <span className="min-w-0 flex-1">
            {t(job.cleanup === 'failed' ? 'mobile.copyCleanup.failed' : status(job, queue))}
            <small className="mt-0.5 block text-sm text-muted">
              {job.source ?? t('mobile.compare.device')} ·{' '}
              {t('mobile.transfers.progress', { sent: job.items.filter(confirmed).length, total: job.items.length })}
            </small>
          </span>
          <ChevronRight className="shrink-0 text-muted rtl:rotate-180" size={18} />
        </button>
      ))}
      <button className={`${action} mt-4`} onClick={() => openPage('upload')}>
        {t('mobile.transfers.new')}
      </button>
    </div>
  );
}

export function TransferStage({
  number,
  title,
  count,
  total,
  detail,
  active = true,
}: {
  number: number;
  title: string;
  count: number;
  total: number;
  detail: string;
  active?: boolean;
}) {
  const done = count === total;
  return (
    <div className="flex items-start gap-3.5 py-2.5">
      <span
        className={`mt-px grid size-[26px] shrink-0 place-items-center rounded-full text-sm font-semibold ${done ? 'bg-[#234633] text-green-200' : active ? 'bg-marker text-canvas' : 'bg-line'}`}
      >
        {done ? <Check size={19} /> : number}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-x-2.5">
          <b>{title}</b>
          <span className="text-sm text-muted">
            {count} / {total}
          </span>
        </div>
        <div className="mt-2.5 mb-1.5 h-[5px] overflow-hidden rounded-full bg-line">
          <div
            className={`h-full motion-safe:transition-[width] ${done ? 'bg-[#9fd9b5]' : 'bg-marker'}`}
            style={{ width: `${(100 * count) / total}%` }}
          />
        </div>
        <small className="block text-sm text-muted">{detail}</small>
      </div>
    </div>
  );
}

function HistoryActions({ job, queue, close }: { job: UploadJob; queue: Queue; close: () => void }) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const forget = canForget(job);
  if (job.cancelled && job.cleanup === 'discard')
    return <p className="mt-4 text-sm text-muted">{t('mobile.transfers.discardLater')}</p>;
  if (!forget && !job.cancelled && jobDone(job)) return null;
  const title = t(
    forget
      ? 'mobile.transfers.forget'
      : job.cancelled
        ? 'mobile.transfers.discardCopies'
        : 'mobile.transfers.cancelJob',
  );
  async function confirm() {
    if (busy) return;
    setBusy(true);
    try {
      if (forget) {
        if (!(await queue.forget(job.id))) throw Error('changed');
        close();
      } else if (job.cancelled) await queue.discard(job.id);
      else if (!(await queue.cancel(job.id, discard))) throw Error('changed');
      setDialog(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="mt-3 min-h-touch w-full text-sm font-semibold text-muted"
        onClick={() => {
          setFailed(false);
          setDiscard(false);
          setDialog(true);
        }}
      >
        {title}
      </button>
      {dialog && (
        <ActionMenu remote={false} title={title} close={() => setDialog(false)}>
          <p>
            {t(
              forget
                ? 'mobile.transfers.forgetWarning'
                : job.cancelled
                  ? 'mobile.transfers.discardWarning'
                  : 'mobile.transfers.stopWarning',
            )}
          </p>
          {!job.cancelled && !forget && ownsCopies(job) && (
            <SettingSwitch
              title={t('mobile.transfers.discardCopies')}
              hint={t('mobile.transfers.discardWarning')}
              checked={discard}
              onChange={setDiscard}
            />
          )}
          {failed && (
            <p role="alert" className="text-error">
              {t('mobile.album.storage')}
            </p>
          )}
          <button className={action + ' text-error'} disabled={busy} onClick={confirm}>
            {title}
          </button>
        </ActionMenu>
      )}
    </>
  );
}

export function UploadDetails({
  job,
  queue,
  close,
  photos,
}: {
  job: UploadJob;
  queue: Queue;
  close: () => void;
  photos: () => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [inspect, setInspect] = useState<string>();
  const total = job.items.length;
  const count = job.items.filter(confirmed).length;
  const destinations = assignments(job);
  const [choosing, setChoosing] = useState<number>();
  const [skipping, setSkipping] = useState<number>();
  const albumError = destinations.findIndex((album) => !!album.error);
  const unclear = destinations.findIndex((album) => album.creating && !!album.error);
  const pending = destinations.reduce((sum, album) => sum + remainingAssignments(job, album), 0);
  const uploaded = total === count;
  const done = jobDone(job);
  const copying = needsCopy(job);
  const removable = !queue.storageError && canRemoveCopies(job);
  const failed = job.items.filter((row) => row.status === 'failed');
  const current = job.items.find((row) => row.status === 'uploading');
  const unavailable = failed.filter(
    (row) => !row.copy && ['source', 'permission', 'missing-copy', 'changed'].includes(row.error ?? ''),
  );
  const reviewing = unavailable.find((row) => row.path === inspect);
  const access = queue.access(job);
  const blocked = needsCard(job, job.volume) && access;
  // Keep the card and folder recovery actions available if a pending read
  // fails after Android has already reported removal of the whole volume.
  const partial = !blocked && unavailable.length > 0 && count > 0 && !!job.files;
  const missing = blocked || (job.tree && failed.some((row) => row.error === 'source'));
  const cardBusy = !queue.cardSafe(job.volume);
  async function restore() {
    const source = await pickUploadSource(job.volume).catch(() => null);
    if (!source || source.tree !== job.tree) return;
    if (job.volume) await queue.refreshCards();
    else void queue.retryJob(job.id, 'source');
  }
  const stopped =
    !blocked &&
    (copying
      ? job.items.every((item) => copied(item) || (!item.verifying && item.status === 'failed'))
      : albumError >= 0 ||
        failed.some((row) => job.stage && !row.copy) ||
        (count + failed.length === total && !uploaded));
  const name = ({ path }: UploadItem) => job.files?.[path]?.name ?? path.slice(path.lastIndexOf('/') + 1);
  const state = t(status(job, queue));
  if (job.cancelled)
    return (
      <div className="space-y-4 px-gutter py-3 [overflow-wrap:anywhere]">
        <h2 className="font-bold">{state}</h2>
        <p>
          {job.source ?? t('mobile.compare.device')} · {t('mobile.transfers.progress', { sent: count, total })}
        </p>
        <p className="text-sm text-muted">
          {t(job.card ? 'mobile.transfers.unchanged' : 'mobile.transfers.originals')}
        </p>
        {ownsCopies(job) && (
          <p>{t(job.cleanup === 'failed' ? 'mobile.copyCleanup.failed' : 'mobile.copyCleanup.kept')}</p>
        )}
        {job.cleanup === 'done' && <p>{t('mobile.copyCleanup.removed')}</p>}
        <HistoryActions key={String(canForget(job))} job={job} queue={queue} close={close} />
        <button className={action} onClick={close}>
          {t('mobile.transfers.all')}
        </button>
      </div>
    );
  const detail = uploaded
    ? t('mobile.transfers.complete')
    : job.paused
      ? t('mobile.transfers.paused')
      : stopped
        ? t('mobile.transfers.retry')
        : current
          ? name(current) + (current.percent ? ' · ' + current.percent + '%' : '')
          : state;
  return (
    <div className="flex min-h-[calc(100%-56px)] flex-col [overflow-wrap:anywhere]">
      <div className="flex-1 px-gutter py-2">
        {partial ? (
          <div className="flex items-center gap-3">
            <Cover src={job.cover} large />
            <div className="min-w-0">
              <h2 className="font-bold" role="status">
                {job.album?.name ?? t('mobile.menu.upload')} ·{' '}
                {t(unavailable.length === 1 ? 'mobile.transfers.oneMissing' : 'mobile.transfers.manyMissing', {
                  number: unavailable.length,
                })}
              </h2>
              <p className="text-sm text-muted">
                {job.source ?? t('mobile.compare.device')} ·{' '}
                {new Date(job.created).toLocaleString(undefined, {
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </p>
            </div>
          </div>
        ) : (
          <TransferSummary
            paths={job.items.map((item) => item.path)}
            options={job}
            target={
              job.album
                ? t('mobile.albumTarget.title', { name: job.album.name })
                : 'Immich · ' + t('video.timelapse.photos')
            }
          />
        )}
        {(destinations.length > 0 || unavailable.length > 0) && (
          <div className="mt-4 grid grid-cols-2 gap-3 text-sm [overflow-wrap:anywhere]">
            <div className="space-y-2 rounded-lg border border-marker bg-panel p-3">
              <CloudCheck className="text-marker" />
              <b className="block text-marker">
                {count} / {total}
              </b>
              <p>{t('mobile.transfers.originalsConfirmed')}</p>
            </div>
            <div className="space-y-2 rounded-lg border border-line bg-panel p-3">
              <SdCard />
              <b className="block">{t('mobile.transfers.open', { number: pending })}</b>
              <p>{destinations.map((a) => a.name).join(' · ') || t('mobile.uploadSource.none')}</p>
            </div>
          </div>
        )}
        {!partial && (
          <section className="mt-[18px] mb-3 rounded-[8px] bg-panel px-3.5 pt-3.5 pb-2">
            <h2 role="status" className="text-[1.22rem] font-semibold leading-tight">
              {state}
            </h2>
            <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
              <summary className="list-none">
                {job.stage && (
                  <TransferStage
                    number={1}
                    title={t('mobile.cardCopy.step')}
                    count={job.items.filter(copied).length}
                    total={total}
                    detail={t(
                      !copying
                        ? failed.some((item) => !item.copy)
                          ? 'mobile.cardCopy.failed'
                          : 'mobile.cardCopy.complete'
                        : blocked
                          ? 'mobile.transfers.missing'
                          : stopped
                            ? 'mobile.transfers.retry'
                            : job.paused
                              ? 'mobile.transfers.paused'
                              : 'mobile.cardCopy.working',
                    )}
                  />
                )}
                <TransferStage
                  number={job.stage ? 2 : 1}
                  active={!copying}
                  title={t('mobile.transfers.confirmed')}
                  count={count}
                  total={total}
                  detail={copying ? t('mobile.cardCopy.after') : detail}
                />
              </summary>
              {expanded &&
                job.items.map((row) => (
                  <div
                    key={row.path}
                    className="flex min-h-touch items-center justify-between gap-2 border-t border-line text-sm"
                  >
                    <bdi>{name(row)}</bdi>
                    {row.status === 'failed' ? (
                      <button className="max-w-[50%] text-error" onClick={() => void queue.retry(job.id, row.path)}>
                        {t('ui.errors.retry')}
                      </button>
                    ) : row.status === 'copying' || row.verifying ? (
                      t('mobile.cardCopy.copying')
                    ) : row.status === 'existing' ? (
                      t('library.navigator.alreadyInAlbum', { name: 'Immich' })
                    ) : confirmed(row) ? (
                      <Check className="shrink-0 text-green-200" aria-label={t('mobile.transfers.done')} />
                    ) : row.status === 'uploading' ? (
                      t('video.export.uploading', { percent: row.percent })
                    ) : copied(row) ? (
                      t('mobile.cardCopy.complete')
                    ) : (
                      t('library.aiJobs.queuedItem')
                    )}
                  </div>
                ))}
            </details>
          </section>
        )}
        <div className="mt-4 space-y-2.5">
          {!!unavailable.length && (
            <section className="space-y-2">
              <h3 className="font-bold">{t('mobile.transfers.checkSource')}</h3>
              <TransferNote
                Icon={SdCard}
                tone="warn"
                title={t(job.card && cardBusy && !blocked ? 'mobile.transfers.keep' : 'mobile.transfers.failed')}
                detail={t('mobile.transfers.unconfirmed', { name: name(unavailable[0]) })}
              />
              {unavailable.map((row) => (
                <button
                  key={row.path}
                  className="flex min-h-touch w-full items-center gap-3 text-start"
                  onClick={() => setInspect(row.path)}
                >
                  <Cover src={row.path === job.items[0]?.path ? job.cover : undefined} />
                  <span className="min-w-0 flex-1">
                    {name(row)}
                    <small className="block text-sm text-muted">{t('mobile.transfers.readFailure')}</small>
                  </span>
                  <ChevronRight size={18} />
                </button>
              ))}
            </section>
          )}
          {reviewing && <SourceRecovery job={job} row={reviewing} queue={queue} close={() => setInspect(undefined)} />}
          {job.excluded?.map((item) => (
            <p key={item.path} className="text-sm text-muted">
              {t('mobile.transfers.excluded', { name: item.name })}
            </p>
          ))}
          {blocked === 'missing' ? (
            <TransferNote
              Icon={SdCard}
              tone="warn"
              title={t('mobile.removable.again')}
              detail={t('mobile.removable.resume')}
            />
          ) : (
            missing &&
            !partial && (
              <TransferNote
                Icon={TriangleAlert}
                tone="warn"
                title={t('mobile.uploadSource.access')}
                detail={
                  <button className="primary-button w-full" onClick={restore}>
                    {t('library.splash.openFolder')}
                  </button>
                }
              />
            )
          )}
          {failed
            .filter((row) => !unavailable.includes(row) && (!missing || row.error !== 'source'))
            .map((row) =>
              job.stage && !row.copy ? (
                <TransferNote
                  key={row.path}
                  Icon={TriangleAlert}
                  tone="error"
                  title={t(row.error === 'no-space' ? 'mobile.cardCopy.space' : 'mobile.cardCopy.failed')}
                  detail={name(row)}
                />
              ) : (
                <TransferNote
                  key={row.path}
                  Icon={TriangleAlert}
                  tone="error"
                  title={t('mobile.transfers.error')}
                  detail={
                    <>
                      {t('mobile.transfers.unconfirmed', { name: name(row) })}{' '}
                      {job.stage && t('mobile.copyCleanup.preserved')}{' '}
                      {row.error === 'permission'
                        ? t('mobile.device.original')
                        : connectionMessage(row.error) && t(connectionMessage(row.error)!)}
                      {failed.length > 1 && (
                        <button className="block text-error" onClick={() => void queue.retry(job.id, row.path)}>
                          {t('ui.errors.retry')}
                        </button>
                      )}
                    </>
                  }
                />
              ),
            )}
          {partial && destinations.length > 0 && (
            <h3 className="mt-4 border-t border-line pt-4 font-bold">{t('mobile.transfers.albumStep')}</h3>
          )}
          {destinations.map((album, index) =>
            album.waived ? (
              <p key={index} className="text-sm text-muted">
                {t('mobile.transfers.skippedAlbum', { name: album.name })}
              </p>
            ) : !album.error && partial ? (
              <p key={index} className="text-sm">
                {t('mobile.transfers.pendingAlbum', { number: remainingAssignments(job, album), name: album.name })}
              </p>
            ) : (
              album.error && (
                <div key={index} className="space-y-2 border-t border-line pt-3">
                  <h3 className="font-bold">
                    {t('mobile.transfers.pendingAlbum', { number: remainingAssignments(job, album), name: album.name })}
                  </h3>
                  <TransferNote
                    Icon={TriangleAlert}
                    tone="warn"
                    title={t(
                      album.creating
                        ? 'mobile.albumTarget.unknown'
                        : (connectionMessage(album.error) ?? 'mobile.album.failed'),
                    )}
                    detail={t('mobile.transfers.backupSeparate')}
                  />
                  <button className={action} onClick={() => setChoosing(index)}>
                    {t('mobile.transfers.replaceAlbum')}
                  </button>
                  <button className={action} onClick={() => setSkipping(index)}>
                    {t('mobile.transfers.skipAlbum')}
                  </button>
                </div>
              )
            ),
          )}
          {choosing !== undefined && (
            <AlbumTargetPicker
              scope={queue.scope}
              offline={queue.network === 'offline'}
              existingOnly={destinations[choosing]?.creating}
              close={() => setChoosing(undefined)}
              choose={(album) => void queue.retryAlbum(job.id, album, choosing)}
            />
          )}
          {skipping !== undefined && (
            <ActionMenu remote={false} title={t('mobile.transfers.skipAlbum')} close={() => setSkipping(undefined)}>
              <p>{t('mobile.transfers.skipWarning', { name: destinations[skipping]?.name })}</p>
              <button
                className={action}
                onClick={() => {
                  void queue.skipAlbum(job.id, skipping);
                  setSkipping(undefined);
                }}
              >
                {t('mobile.transfers.confirmSkip')}
              </button>
            </ActionMenu>
          )}
          {partial || (uploaded && !total) ? null : uploaded ? (
            <TransferNote
              Icon={CloudCheck}
              title={t(job.excluded?.length ? 'mobile.transfers.withExclusions' : 'mobile.transfers.success')}
              tone="success"
              detail={
                removable && !job.cleanup ? (
                  t('mobile.copyCleanup.kept')
                ) : (
                  <>
                    {job.cleanup === 'done' && t('mobile.copyCleanup.removed')}{' '}
                    {t(job.card ? 'mobile.transfers.unchanged' : 'mobile.transfers.originals')}
                  </>
                )
              }
            />
          ) : job.stage && !copying && !cardBusy ? (
            <TransferNote
              Icon={CheckCheck}
              title={t(access === 'missing' ? 'mobile.removable.removed' : 'mobile.cardCopy.safe')}
              tone="success"
              detail={t('mobile.cardCopy.saved', {
                quantity: t(total === 1 ? 'mobile.transfers.file' : 'mobile.transfers.files', { number: total }),
              })}
            />
          ) : (
            job.card &&
            !missing &&
            access !== 'missing' && (
              <TransferNote
                Icon={SdCard}
                title={t('mobile.transfers.keep')}
                detail={t(job.stage ? 'mobile.cardCopy.keep' : 'mobile.transfers.read')}
              />
            )
          )}
          {job.cleanup === 'failed' && (
            <TransferNote
              Icon={TriangleAlert}
              tone="error"
              title={t('mobile.copyCleanup.failed')}
              detail={t('mobile.transfers.retry')}
            />
          )}
          {!done && !copying && !stopped && !job.mobile && queue.network !== 'wifi' && (
            <TransferNote
              Icon={WifiOff}
              tone="warn"
              title={t('mobile.transfers.noWifi')}
              detail={t('mobile.transfers.automatic')}
            />
          )}
        </div>
        {removable && (
          <button className={`${action} mt-3`} onClick={() => void queue.removeCopies(job.id)}>
            {t('mobile.copyCleanup.remove')}
          </button>
        )}
        {!done && (queue.network !== 'wifi' || job.mobile) && (
          <MobileDataSwitch checked={job.mobile} onChange={(value) => void queue.allowMobile(job.id, value)} />
        )}
        {!done && !stopped && !unavailable.length && (
          <button className={`${action} mt-3`} onClick={() => void queue.pause(job.id, !job.paused)}>
            {job.paused ? <Play size={20} /> : <Pause size={20} />}
            {t(job.paused ? 'mobile.album.resume' : 'mobile.transfers.pause')}
          </button>
        )}
        {job.stage && !uploaded && (
          <p className="mt-4 text-sm text-muted">
            {t(job.autoRemove ? 'mobile.copyCleanup.wait' : 'mobile.copyCleanup.keep')}
          </p>
        )}
        <HistoryActions key={String(canForget(job))} job={job} queue={queue} close={close} />
      </div>
      <div className="sticky bottom-0 border-t border-line bg-panel px-gutter py-2.5">
        {unavailable.length > 0 && job.files && !queue.storageError ? (
          <div className="grid grid-cols-2 gap-3">
            <button className={action} onClick={() => void queue.pause(job.id, !job.paused)}>
              {t(job.paused ? 'mobile.album.resume' : 'mobile.transfers.pause')}
            </button>
            <button className={action + ' bg-marker text-canvas'} onClick={() => setInspect(unavailable[0].path)}>
              {t('mobile.transfers.checkFile')}
            </button>
          </div>
        ) : (
          <button
            className={`${action} ${done || stopped || queue.storageError ? 'bg-marker text-canvas' : ''}`}
            onClick={
              queue.storageError
                ? queue.retrySave
                : unclear >= 0
                  ? () => setChoosing(unclear)
                  : stopped
                    ? () => void queue.retryJob(job.id)
                    : done
                      ? photos
                      : close
            }
          >
            {t(
              unclear >= 0 && !queue.storageError
                ? 'mobile.album.select'
                : queue.storageError || stopped
                  ? 'ui.errors.retry'
                  : done
                    ? 'mobile.transfers.photos'
                    : 'mobile.transfers.all',
            )}
          </button>
        )}
      </div>
    </div>
  );
}

export function OverlapSummary({
  plan,
  name,
}: {
  plan: { owners: UploadJob[]; added: number; queued: number };
  name?: string;
}) {
  const { t } = useTranslation();
  const prior = [...new Set(plan.owners.map((owner) => owner.album?.name ?? t('video.timelapse.photos')))].join(', ');
  return (
    <section className="my-4 space-y-4 text-[0.94rem] [overflow-wrap:anywhere]">
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-line bg-panel p-3">
          {plan.owners.some((job) => job.paused) ? <Pause /> : <ArrowUpDown />}
          <b className="my-2 block">{t('mobile.transfers.inProgress', { number: plan.queued, name: prior })}</b>
          <span className="text-sm text-muted">
            {t(plan.owners.some((job) => job.paused) ? 'library.aiJobs.pausedItem' : 'mobile.transfers.uploading')}
          </span>
        </div>
        <div className="rounded-lg border border-marker bg-panel p-3 text-marker">
          <CloudCheck />
          <b className="my-2 block">{t('mobile.transfers.additional', { number: plan.added })}</b>
          <span className="text-sm text-muted">{name ?? t('video.timelapse.photos')}</span>
        </div>
      </div>
      <p className="text-muted">{t('mobile.transfers.preserved')}</p>
      {name && (
        <TransferNote
          Icon={SdCard}
          title={t('mobile.albumTarget.title', { name })}
          detail={t('mobile.transfers.onlyOnce')}
        />
      )}
    </section>
  );
}

function SourceRecovery({
  job,
  row,
  queue,
  close,
}: {
  job: UploadJob;
  row: UploadItem;
  queue: Queue;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [confirm, setConfirm] = useState(false);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const file = job.files?.[row.path];
  const name = file?.name ?? row.path;
  async function replace() {
    setChecking(true);
    setFailed(false);
    try {
      const source = await pickUploadSource();
      if (!source || !file?.checksum) return;
      for await (const batch of sourceFiles(source)) {
        for (const candidate of batch.sort((a, b) => Number(b.name === name) - Number(a.name === name))) {
          if (!active.current) return;
          if (file.size && candidate.size && candidate.size !== file.size) continue;
          const checked = await checkSourceFile(candidate, queue.scope, false).catch(() => undefined);
          if (!active.current) return;
          if (checked?.checksum !== file.checksum) continue;
          await queue.replaceSource(job.id, row.path, checked, source);
          close();
          return;
        }
      }
      setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }
  return (
    <ActionMenu
      remote={false}
      title={t(confirm ? 'mobile.transfers.exclude' : 'mobile.transfers.checkFile')}
      close={close}
    >
      <p className="mb-3 text-[0.94rem] [overflow-wrap:anywhere]">
        {t(confirm ? 'mobile.transfers.excludeWarning' : 'mobile.transfers.findOriginal', { name })}
      </p>
      {confirm ? (
        <button
          className={action + ' text-error'}
          onClick={() => {
            void queue.exclude(job.id, row.path);
            close();
          }}
        >
          {t('mobile.transfers.confirmExclude')}
        </button>
      ) : (
        <>
          {failed && (
            <p role="alert" className="my-2 text-sm text-error">
              {t('mobile.transfers.noMatch')}
            </p>
          )}
          <button disabled={checking} className={action + ' bg-marker text-canvas'} onClick={() => void replace()}>
            {t(checking ? 'immich.settings.working' : 'mobile.transfers.replaceSource')}
          </button>
          <button
            disabled={checking}
            className={action}
            onClick={() => {
              void queue.retry(job.id, row.path);
              close();
            }}
          >
            {t('ui.errors.retry')}
          </button>
          <button disabled={checking} className={action + ' text-error'} onClick={() => setConfirm(true)}>
            {t('mobile.transfers.exclude')}
          </button>
        </>
      )}
      <button className={action} onClick={close}>
        {t('library.header.cancel')}
      </button>
    </ActionMenu>
  );
}
