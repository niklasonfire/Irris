import { formatBytes } from '@rapidraw/utils/formatBytes';
import {
  Album,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Clock,
  CloudCheck,
  FolderOpen,
  ImageOff,
  LoaderCircle,
  Smartphone,
  WifiOff,
} from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlbumTargetPicker } from './AlbumPicker';
import { SelectionTile } from './ImmichSelection';
import { LibraryHeader } from './MobileNavigation';
import {
  SdCard,
  MobileDataSwitch,
  OverlapSummary,
  TransferNote,
  TransferSummary,
  useTransfers,
} from './OriginalUploads';
import { SettingSwitch } from './SettingSwitch';
import { confirmed, overlap, reservedUploads, type AlbumTarget, type TransferOptions } from './uploadQueue';
import {
  checkSourceBatch,
  pickUploadSource,
  sourceFiles,
  sourcePairs,
  sourceThumbnail,
  type SourceFile,
  type SourceFormat,
  type UploadCard,
  type UploadSource,
} from './uploadSource';
import { useGalleryViewport } from './useGalleryViewport';
import { useLocalThumbnail } from './useLocalThumbnail';
import { useSelectionGesture } from './useSelectionGesture';

export function PhotoUpload({
  active,
  back,
  initialCard,
}: {
  active: boolean;
  back: () => void;
  initialCard?: UploadCard;
}) {
  const { t } = useTranslation();
  const { uploads } = useTransfers();
  const initialSource = initialCard?.sources[0];
  const [source, setSource] = useState(initialSource);
  const [failure, setFailure] = useState(false);
  const [picking, setPicking] = useState(false);
  const [revision, refresh] = useState(0);

  async function pick() {
    setPicking(true);
    setFailure(false);
    try {
      const chosen = await pickUploadSource(!source ? initialCard?.volume : undefined);
      if (chosen) {
        const restoring = source?.tree === chosen.tree && uploads!.access(chosen) === 'permission';
        if (chosen.volume) await uploads!.refreshCards();
        if (restoring) return;
        setSource(chosen);
        refresh((n) => n + 1);
      } else if (!source) back();
    } catch {
      setFailure(true);
    } finally {
      setPicking(false);
    }
  }

  const open = useEffectEvent(pick);
  useEffect(() => {
    if (initialSource) return;
    // Defer until mounted so React's development re-mount doesn't open two pickers.
    const handle = window.setTimeout(open, 0);
    return () => window.clearTimeout(handle);
  }, [initialSource]);

  return (
    <section hidden={!active} className="min-h-0 flex-1 [overflow-wrap:anywhere]">
      {source ? (
        <SourceGrid
          key={revision}
          source={source}
          active={active}
          pick={pick}
          picking={picking}
          failed={failure}
          back={back}
        />
      ) : (
        <>
          <LibraryHeader title={t('mobile.menu.upload')} onBack={back} />
          {failure ? (
            <div className="settings-group">
              <p role="alert">{t('mobile.uploadSource.access')}</p>
              <button className="primary-button w-full" onClick={pick}>
                {t('library.splash.openFolder')}
              </button>
            </div>
          ) : (
            <LoaderCircle className="mx-auto mt-12 animate-spin" />
          )}
        </>
      )}
    </section>
  );
}

function ActionBar({
  hint,
  children,
  disabled,
  onClick,
}: {
  hint: string;
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <div className="shrink-0 border-t border-line bg-panel px-gutter py-2.5 text-center">
      <p className="mb-1.5 text-sm text-muted" role="status">
        {hint}
      </p>
      <button
        className="primary-button w-full rounded-md bg-marker text-[0.9375rem] font-bold text-canvas disabled:bg-control disabled:text-muted"
        disabled={disabled}
        onClick={onClick}
      >
        {children}
      </button>
    </div>
  );
}

function Preview({ path }: { path: string }) {
  const src = useLocalThumbnail(path, sourceThumbnail);
  return src ? (
    <img src={src} className="absolute inset-0 size-full object-cover" alt="" draggable={false} />
  ) : src === null ? (
    <ImageOff className="text-muted" />
  ) : (
    <LoaderCircle className="animate-spin text-muted" />
  );
}

function SourceGrid({
  source,
  active,
  pick,
  picking,
  failed,
  back,
}: {
  source: UploadSource;
  active: boolean;
  pick: () => void;
  picking: boolean;
  failed: boolean;
  back: () => void;
}) {
  const { t } = useTranslation();
  const { uploads } = useTransfers();
  const [mobile, setMobile] = useState(uploads!.mobile);
  const [stage, setStage] = useState(false);
  const [autoRemove, setAutoRemove] = useState(true);
  const [album, setAlbum] = useState<AlbumTarget>();
  const [setup, setSetup] = useState(false);
  const [files, setFiles] = useState<SourceFile[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'missing'>('loading');
  const [filter, setFilter] = useState<SourceFormat>('all');
  const [omitted = new Set<string>(), setOmitted] = useState<Set<string>>();
  const [checked, setChecked] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const pinch = useRef(null);
  const label = t(source.card ? 'mobile.uploadSource.card' : 'mobile.uploadSource.phone') + ' · ' + source.name;
  const access = uploads!.access(source);
  const ready = state === 'ready';

  useEffect(() => {
    // Keep an already checked selection and its original hashes on reinsertion.
    // Resume an interrupted scan only while the same grant is readable.
    if (access || ready) return;
    let active = true;
    async function scan() {
      try {
        const scanned: SourceFile[] = [];
        for await (const batch of sourceFiles(source)) {
          if (!active) return;
          if (batch.length) {
            scanned.push(...batch);
            setFiles([...scanned]);
          }
        }
        // Keep the grid responsive. Android streams one file at a time,
        // overlapping it with at most four remote checks.
        for (let i = 0; i < scanned.length; i += 4) {
          if (!active) return;
          const batch = await checkSourceBatch(scanned.slice(i, i + 4), uploads!.scope, uploads!.network !== 'offline');
          if (!active) return;
          scanned.splice(i, batch.length, ...batch);
          setFiles([...scanned]);
          setChecked(i + batch.length);
        }
        if (active) setState(scanned.length && scanned.every((file) => file.unreadable) ? 'missing' : 'ready');
      } catch {
        if (active) setState('missing');
      }
    }
    const timer = window.setTimeout(() => void scan(), 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [source, uploads, access, ready]);

  useLayoutEffect(() => {
    if (!active || !setup) return;
    function leave(event: Event) {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setSetup(false);
    }
    window.addEventListener('mobile-back', leave);
    return () => window.removeEventListener('mobile-back', leave);
  }, [active, setup]);

  const jobs = uploads!.jobs();
  const pairs = useMemo(() => sourcePairs(files), [files]);
  const { rows, keys, total, existing, unknown, skipped } = useMemo(() => {
    const reserved = reservedUploads(jobs);
    const keys: string[] = [];
    let total = 0,
      existing = 0,
      skipped = 0,
      unknown = false;
    const tiles = pairs.flatMap(({ key, raw, jpeg }) => {
      const shown = [...(raw && filter !== 'jpeg' ? [raw] : []), ...(jpeg && filter !== 'raw' ? [jpeg] : [])];
      if (!shown.length) return [];
      let queued = false;
      let unreadable = false;
      const available = shown.filter((file) => {
        total++;
        if (file.blocked) {
          unknown = true;
          skipped++;
          return false;
        }
        if (file.unreadable) {
          unreadable = true;
          skipped++;
          return false;
        }
        const item = reserved(file.path, file.checksum);
        if (file.existing || (item && confirmed(item))) {
          existing++;
          return false;
        }
        if (item) queued = true;
        if (file.existing === null) unknown = true;
        return true;
      });
      if (available.length) keys.push(key);
      const visible = available.length ? available : shown;
      const preview = jpeg && !jpeg.unreadable ? jpeg.path : shown[0].path;
      return [{ key, available, queued, unreadable, visible, preview }];
    });
    return { rows: new Map([['', tiles]]), keys, total, existing, unknown, skipped };
  }, [pairs, jobs, filter]);
  const selected = useMemo(() => {
    const unique = new Map<string, SourceFile>();
    for (const tile of rows.get('')!) {
      if (omitted.has(tile.key)) continue;
      for (const file of tile.available) {
        const key = file.checksum ?? file.path;
        if (!unique.has(key)) unique.set(key, file);
      }
    }
    return [...unique.values()];
  }, [rows, omitted]);
  const viewport = useGalleryViewport(grid, rows, 3, pinch, false);
  // Drag over exclusions so newly discovered files remain selected. Only
  // visible shots change, even if a different filter hides earlier choices.
  const aliases = useMemo(() => keys.map((key) => [key]), [keys]);
  useSelectionGesture(grid, aliases, omitted, setOmitted);
  const all = keys.every((key) => !omitted.has(key));
  function toggle(targets: string[], exclude: boolean) {
    const next = new Set(omitted);
    for (const key of targets) {
      if (exclude) next.add(key);
      else next.delete(key);
    }
    setOmitted(next);
  }
  const formatLabels = {
    all: t('video.mediaPool.all'),
    raw: t('library.smartAlbum.values.raw'),
    jpeg: t('library.smartAlbum.values.jpeg'),
  };
  const bytes = selected.reduce((sum, file) => sum + (file.size ?? NaN), 0);
  const count = (number: number) => t(number === 1 ? 'mobile.transfers.file' : 'mobile.transfers.files', { number });
  const summary = selected.length
    ? t('mobile.uploadSource.selected', { quantity: count(selected.length) }) +
      (Number.isFinite(bytes) ? ' · ' + formatBytes(bytes, t, 0) : '')
    : t(keys.length ? 'mobile.uploadPairs.empty' : 'mobile.uploadPairs.none');
  return (
    <>
      <div hidden={setup} className="flex h-full flex-col">
        <div
          ref={grid}
          className="relative min-h-0 flex-1 touch-pan-y overflow-y-auto [overflow-anchor:none]"
          onScroll={viewport.measure}
        >
          <LibraryHeader title={t('mobile.menu.upload')} onBack={back} />
          <button
            className="flex min-h-14 w-full items-center gap-3 px-gutter pt-1.5 pb-1 text-start text-[0.9375rem]"
            onClick={pick}
            disabled={picking}
          >
            {source.card ? <SdCard className="shrink-0" size={23} /> : <FolderOpen className="shrink-0" size={23} />}
            <span className="min-w-0 flex-1">
              <b>{label}</b>
              <small className="block text-[0.8125rem] text-muted">
                {count(total)} ·{' '}
                {state === 'loading'
                  ? `${checked}/${files.length}`
                  : unknown
                    ? t('mobile.uploadPairs.unknown')
                    : t('mobile.uploadPairs.existing', { number: existing })}
              </small>
            </span>
            {state === 'loading' || picking ? (
              <LoaderCircle className="animate-spin" />
            ) : (
              <ChevronDown size={18} className="shrink-0 text-muted" />
            )}
          </button>
          {access && (
            <div className="grid justify-items-center gap-3 px-8 py-16 text-center" role="status">
              <SdCard size={40} className="text-muted" />
              <h2 className="text-[1.06rem] leading-[1.3] font-semibold">{t('mobile.transfers.missing')}</h2>
              <p className="text-[0.875rem] text-pretty text-muted">
                {t(access === 'missing' ? 'mobile.removable.choose' : 'mobile.uploadSource.access')}
              </p>
            </div>
          )}
          {!access && (failed || state === 'missing') && (
            <p className="p-gutter text-error" role="alert">
              {t('mobile.uploadSource.access')}
            </p>
          )}
          {!access && ready && skipped > 0 && (
            <p className="px-gutter py-2 text-sm text-error" role="alert">
              {t('library.opened.skipped', { count: skipped })}
            </p>
          )}
          {!access && ready && !files.length && (
            <p className="p-gutter text-muted">{t('library.grid.emptyViews.all')}</p>
          )}
          <div
            hidden={!!access}
            className="flex min-h-14 flex-wrap items-center gap-1.5 px-gutter text-[0.8125rem] max-[355px]:gap-1 max-[355px]:px-2.5"
          >
            {(['all', 'raw', 'jpeg'] as const).map((value) => (
              <button
                key={value}
                aria-pressed={filter === value}
                className="relative isolate min-h-touch min-w-touch px-3 font-medium before:absolute before:inset-x-0 before:inset-y-[7px] before:-z-10 before:rounded-full before:bg-control aria-pressed:text-marker aria-pressed:before:bg-[#403714] max-[355px]:px-2"
                onClick={() => {
                  setFilter(value);
                  grid.current?.scrollTo(0, 0);
                }}
              >
                {formatLabels[value]}
              </button>
            ))}
            {!!keys.length && (
              <button
                className="ms-auto min-h-touch px-3 text-muted max-[355px]:px-2"
                onClick={() => toggle(keys, all)}
              >
                {t(all ? 'library.culling.none' : 'mobile.uploadSource.new')}
              </button>
            )}
          </div>
          <div hidden={!!access} ref={viewport.body} className="relative" style={{ height: viewport.height }}>
            {viewport.rows.map(({ top, photos }) => (
              <div key={photos[0].key} className="absolute inset-x-0 grid grid-cols-3 gap-[2px]" style={{ top }}>
                {photos.map(({ key, preview, visible, available, queued, unreadable }) => {
                  const Mark = unreadable ? ImageOff : queued ? Clock : CloudCheck;
                  const name = visible.map((file) => file.name).join(' + ');
                  return (
                    <div
                      key={key}
                      data-selectable={available.length ? key : undefined}
                      className="relative grid aspect-square place-items-center overflow-hidden bg-control select-none [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]"
                    >
                      <Preview path={preview} />
                      <span className="absolute start-1.5 bottom-1.5 rounded bg-black/75 px-1 py-0.5 text-[0.6875rem] font-bold">
                        {visible
                          .map((file) => (/\.jpe?g$/i.test(file.name) ? formatLabels.jpeg : formatLabels.raw))
                          .join(' + ')}
                      </span>
                      {!available.length ? (
                        <div className="absolute inset-0 bg-black/40">
                          <Mark
                            aria-label={name}
                            className={`absolute end-1.5 top-1.5 rounded p-0.5 ${unreadable ? 'bg-black/75 text-error' : 'bg-green-950/85 text-green-100'}`}
                          />
                        </div>
                      ) : (
                        <SelectionTile
                          name={name}
                          selected={!omitted.has(key)}
                          toggle={() => toggle([key], !omitted.has(key))}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          <div hidden={!!access} className="space-y-3 p-gutter text-sm text-muted">
            <p className="flex items-center gap-2">
              <CloudCheck className="shrink-0 text-green-200" size={20} />
              {t('mobile.uploadPairs.skip')}
            </p>
            <p>{t('mobile.uploadPairs.hint')}</p>
          </div>
        </div>
        {!access && (
          <ActionBar
            hint={summary}
            disabled={picking || !selected.length || state !== 'ready'}
            onClick={() => setSetup(true)}
          >
            {t('mobile.uploadSource.next')} <ArrowRight size={20} className="rtl:rotate-180" />
          </ActionBar>
        )}
      </div>
      {setup && (
        <TransferSetup
          selected={selected}
          label={label}
          source={source}
          stage={stage}
          setStage={setStage}
          autoRemove={autoRemove}
          setAutoRemove={setAutoRemove}
          album={album}
          setAlbum={setAlbum}
          mobile={mobile}
          setMobile={setMobile}
          back={() => setSetup(false)}
        />
      )}
    </>
  );
}

function TransferSetup({
  selected,
  label,
  source: { card, tree, volume },
  stage,
  setStage,
  autoRemove,
  setAutoRemove,
  album,
  setAlbum,
  mobile,
  setMobile,
  back,
}: {
  selected: SourceFile[];
  label: string;
  source: UploadSource;
  stage: boolean;
  setStage: (value: boolean) => void;
  autoRemove: boolean;
  setAutoRemove: (value: boolean) => void;
  album?: AlbumTarget;
  setAlbum: (value?: AlbumTarget) => void;
  mobile: boolean;
  setMobile: (value: boolean) => void;
  back: () => void;
}) {
  const { t } = useTranslation();
  const { uploads, enqueue } = useTransfers();
  const [choosing, setChoosing] = useState(false);
  const unavailable = uploads!.access({ tree, volume });
  const cover = useLocalThumbnail(selected[0]?.path, sourceThumbnail);
  const allowed = uploads!.network === 'wifi' || (uploads!.network === 'mobile' && mobile);
  const paths = selected.map((file) => file.path);
  const plan = overlap(uploads!.jobs(), selected);
  const options: TransferOptions = {
    source: label,
    tree,
    volume,
    card,
    stage,
    autoRemove,
    album,
    mobile,
    cover: cover ?? undefined,
    files: Object.fromEntries(selected.map(({ path, name, size, checksum }) => [path, { name, size, checksum }])),
  };
  const quantity = t(paths.length === 1 ? 'mobile.transfers.file' : 'mobile.transfers.files', { number: paths.length });
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <LibraryHeader title={t('mobile.menu.upload')} onBack={back} />
        <div className="px-gutter pt-2 pb-4">
          <TransferSummary paths={paths} options={options} />
          {!!plan.queued && <OverlapSummary plan={plan} name={album?.name} />}
          <div className="my-4 border-b border-line">
            <button
              className="flex w-full items-center gap-3 py-3.5 text-start text-[0.9375rem]"
              onClick={() => setChoosing(true)}
            >
              <Album size={23} className="shrink-0" />
              <span className="min-w-0 flex-1">
                {t('mobile.uploadSource.album')}
                <small className="mt-1 block text-sm text-muted">{album?.name ?? t('mobile.uploadSource.none')}</small>
              </span>
              <ChevronRight className="shrink-0 text-muted rtl:rotate-180" size={18} />
            </button>
            {choosing && (
              <AlbumTargetPicker
                scope={uploads!.scope}
                offline={uploads!.network === 'offline'}
                target={album}
                choose={setAlbum}
                clear={() => {
                  setAlbum();
                  setChoosing(false);
                }}
                close={() => setChoosing(false)}
              />
            )}
          </div>
          {card && (
            <>
              <h2 className="mt-6 mb-3 text-[1.0625rem] font-bold">{t('mobile.uploadSource.method')}</h2>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-control p-1">
                {[false, true].map((copy) => {
                  const Icon = copy ? Smartphone : SdCard;
                  return (
                    <button
                      key={String(copy)}
                      aria-pressed={stage === copy}
                      className="flex min-h-touch items-center justify-center gap-2 rounded-md p-1 text-[0.94rem] [overflow-wrap:anywhere] aria-pressed:bg-marker aria-pressed:text-canvas"
                      onClick={() => setStage(copy)}
                    >
                      <Icon size={18} className="shrink-0" />
                      {t(copy ? 'mobile.transfers.copy' : 'mobile.transfers.direct')}
                    </button>
                  );
                })}
              </div>
              <p className="mt-3 text-[0.94rem] font-bold">
                {stage
                  ? t('mobile.transfers.storageNeed', {
                      amount: formatBytes(
                        selected.reduce((bytes, file) => bytes + (file.size ?? 0), 0),
                        t,
                        0,
                      ),
                    })
                  : t('mobile.uploadSource.direct')}
              </p>
              <p className="mt-1 mb-2 text-sm text-muted">
                {t(stage ? 'mobile.transfers.afterRelease' : 'mobile.uploadSource.directHint')}
              </p>
              {stage && (
                <SettingSwitch
                  checked={autoRemove}
                  onChange={setAutoRemove}
                  title={t('mobile.copyCleanup.title')}
                  hint={t('mobile.copyCleanup.hint')}
                />
              )}
            </>
          )}
          <div className="mb-3 border-t border-line">
            <MobileDataSwitch
              checked={mobile}
              onChange={setMobile}
              hint={t(mobile ? 'mobile.uploadSource.both' : 'mobile.uploadSource.wifi')}
            />
          </div>
          {!allowed && (
            <TransferNote
              Icon={WifiOff}
              tone="warn"
              title={t('mobile.transfers.noWifi')}
              detail={t(
                stage ? 'mobile.cardCopy.wait' : card ? 'mobile.uploadSource.wait' : 'mobile.transfers.automatic',
              )}
            />
          )}
          {unavailable && (
            <TransferNote
              Icon={SdCard}
              tone="error"
              title={t('mobile.transfers.missing')}
              detail={t('mobile.uploadSource.access')}
            />
          )}
        </div>
      </div>
      <ActionBar
        hint={t(card ? 'mobile.uploadSource.originals' : 'mobile.transfers.originals')}
        disabled={!paths.length || !!unavailable}
        onClick={() => enqueue(paths, options)}
      >
        {plan.queued && album
          ? t(plan.added ? 'mobile.transfers.addToAlbum' : 'mobile.transfers.assignOnly', {
              number: plan.added,
              total: plan.queued + plan.added,
            })
          : !plan.added
            ? t(plan.owners.length === 1 ? 'mobile.transfers.openExisting' : 'mobile.transfers.title')
            : plan.queued
              ? t('mobile.transfers.newUploads', { number: plan.added })
              : stage
                ? t(allowed ? 'mobile.cardCopy.now' : 'mobile.cardCopy.later')
                : allowed
                  ? t('mobile.uploadSource.start', { quantity })
                  : t('mobile.uploadSource.later')}
      </ActionBar>
    </div>
  );
}
