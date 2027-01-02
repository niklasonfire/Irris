import { MixedRating } from './MixedRating';
import { eligibleCopies } from './MatchInfo';
import { useSelectionPins } from './OfflineAlbum';
import { overlap, type AlbumTarget } from './uploadQueue';
import { OverlapSummary, TransferNote, TransferSummary, useTransfers } from './OriginalUploads';
import { AlbumTargetPicker, useAlbumActions } from './AlbumPicker';
import { ActionFeedback, ActionMenu, ActionNotices } from './ImmichActionUI';
import { RatingControls, RatingFeedback, Stars, type Review } from './ImmichRating';
import { useRatings, type Rating, type Ratings } from './useRatings';
import { useArchive, ArchiveView, ArchiveFeedback } from './ImmichArchive';
import { useFavorites } from './useFavorites';
import {
  Archive,
  ArchiveRestore,
  Trash2,
  Cloud,
  CloudCheck,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Download,
  Ellipsis,
  Flag,
  Info,
  ThumbsDown,
  Star,
  RotateCcw,
  Heart,
  HeartOff,
  LoaderCircle,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  originalFiles,
  type SelectionOriginal,
  selectionName,
  useSelectionTools,
  type SelectionTools,
} from './SelectionTools';
import { displayLocal, type GalleryItem } from './gallery';
import { Thumbnail, type Photo } from './ImmichThumbnail';

export type PinStatus = string[] | null | 'loading' | 'unavailable';

type Props = {
  scope: string;
  offline?: boolean;
  albumId?: string;
} & (GroupActions | ViewerActions);

interface GroupActions {
  photos: Photo[];
  items: GalleryItem[];
  local?: SelectionTools;
  finish: () => void;
  localViewer?: {
    review: Review;
    photo: Photo;
    context: React.ReactNode;
    more: boolean;
    setMore: (open: boolean) => void;
    edit: () => void;
    info: () => void;
    exportPair?: () => void;
    busy: boolean;
  };
}

interface ViewerActions {
  edited?: boolean;
  readOnly?: boolean;
  info: () => void;
  review: Review;
  photo: Photo;
  onReady?: () => void;
  loadingStack: boolean;
  stack: boolean;
  edit?: () => void;
  pinStatus: PinStatus;
  changePin: (action: 'unpin' | 'plan') => void;
  more: boolean;
  setMore: (open: boolean) => void;
}

interface Action {
  // ADR 0001 reserves the numbered shortcuts. Unassigned actions go into More.
  danger?: boolean;
  slot?: 1 | 2 | 3 | 4 | 5;
  icon: LucideIcon;
  label: string;
  detail?: string;
  accessibleName?: string;
  disabled?: boolean;
  busy?: boolean;
  reading?: boolean;
  pressed?: boolean | 'mixed';
  expanded?: boolean;
  run: () => void;
}

export function ImmichActions(props: Props) {
  const view = useContext(ArchiveView);
  const archive = useArchive();
  const { t } = useTranslation();
  const onReady = 'photo' in props && view === 'trash' ? props.onReady : undefined;
  useLayoutEffect(() => onReady?.(), [onReady]);
  if (view === 'trash') {
    const photos = 'photos' in props ? props.photos : props.readOnly ? [] : [props.photo];
    return (
      <>
        {!('photos' in props) && (
          <ActionNotices>
            <ArchiveFeedback />
          </ActionNotices>
        )}
        <div className="bottom-bar w-full px-gutter">
          <button
            className="primary-button"
            disabled={props.offline || archive.busy}
            onClick={() => void archive.apply(photos, 'restore')}
          >
            <ArchiveRestore size={20} />
            {t(props.offline ? 'mobile.disconnected' : 'mobile.organize.restore')}
          </button>
        </div>
      </>
    );
  }
  if ('photos' in props && props.localViewer) return <ActionBar {...props} rating={props.localViewer.review.rating} />;
  if ('photos' in props) return <SelectionActions key={props.scope} {...props} />;
  return <ActionBar {...props} rating={props.review.rating} />;
}

function SelectionActions(props: Props & { photos: Photo[] }) {
  const rating = useRatings(props.scope, props.photos, !!props.offline);
  return <ActionBar {...props} rating={rating} />;
}

function ActionBar(props: Props & { rating: Ratings }) {
  const { t } = useTranslation();
  const selection = 'photos' in props ? props.photos : undefined;
  const viewer = 'photo' in props ? props : undefined;
  const photo = viewer?.photo;
  const photos = useMemo(() => selection ?? (viewer?.readOnly ? [] : [photo!]), [selection, photo, viewer?.readOnly]);
  const localViewer = 'items' in props ? props.localViewer : undefined;
  const [selectionMore, setSelectionMore] = useState(false);
  const more = viewer?.more ?? localViewer?.more ?? selectionMore;
  const setMore = viewer?.setMore ?? localViewer?.setMore ?? setSelectionMore;
  const favorite = useFavorites(props.scope, photos, !!props.offline);
  const albums = useAlbumActions(props.scope, photos, !!props.offline, !!selection, props.albumId);
  const { rating } = props;
  const sharedError =
    favorite.error &&
    favorite.error === rating.error &&
    favorite.failed.length === rating.failed.length &&
    favorite.failed.every((photo, index) => rating.failed[index].id === photo.id);

  const review = viewer?.review ?? localViewer?.review;
  const onReady = viewer?.onReady;
  const ready = (review?.active || !!albums.context) && !rating.reading && !favorite.reading;
  useLayoutEffect(() => {
    if (ready) onReady?.();
  }, [ready, onReady]);
  const canAdvance = !!(review?.active && review.auto && review.advance && !viewer?.loadingStack && !more);
  const advance = useRef<() => void>(undefined);
  // Only a new rating can arm auto-advance. Swiping back to a still-mounted
  // photo must not revive an advance cancelled by the first swipe.
  useLayoutEffect(
    () => () => {
      advance.current = undefined;
    },
    [canAdvance, photo?.id],
  );
  async function rate(value: Rating) {
    setRatingMenu(false);
    advance.current = canAdvance && value !== 0 ? review?.advance : undefined;
    if (await rating.rate(value)) advance.current?.();
    advance.current = undefined;
  }
  const [ratingMenu, setRatingMenu] = useState(false);
  const reject: Action = {
    icon: selection ? ThumbsDown : Flag,
    label: t('library.duplicates.reject'),
    disabled: viewer?.loadingStack || !!localViewer || viewer?.readOnly || (!!photos.length && rating.disabled),
    reading: !!viewer && rating.reading,
    pressed: rating.mixedRejection ? 'mixed' : rating.value === -1,
    run: () => void rate(rating.value === -1 ? 0 : -1),
  };
  const [confirm, setConfirm] = useState<'favorite' | 'reject' | 'archive' | 'trash' | 'album' | 'local'>();
  const group = 'items' in props ? props : undefined;
  const remoteDisabled =
    viewer?.readOnly || viewer?.loadingStack || (localViewer && (!props.scope || localViewer.busy || review?.active));
  const items = group?.items;
  const tools = useSelectionTools(items, group?.local, group?.finish, !!localViewer);
  const uncertain = items?.filter((item) => item.uncertainMatch || (item.cloud && !item.remote)).length ?? 0;
  const total = items?.length ?? 1;
  const needsChoice = !!items?.some((item) => !item.match?.target && eligibleCopies(item.match).length);
  const [compareRating, setCompareRating] = useState(false);
  const [albumTarget, setAlbumTarget] = useState<AlbumTarget | 'pick'>();
  const mixed = tools.originals.length > 0 && tools.originals.length + photos.length === total;
  const single = items?.length === 1 ? items[0] : undefined;
  const localFile = single && displayLocal(single);
  const [info, setInfo] = useState(false);
  const inImmich = (number: number) => t('mobile.selection.inImmich', { number });
  const unchanged = (number: number) => t('mobile.selection.unchanged', { number });
  const summary = (number: number) => inImmich(number) + (number < total ? ' · ' + unchanged(total - number) : '');
  const pins = useSelectionPins(props.scope, selection, more, !!props.offline, summary(photos.length));
  function remote(targets: Photo[], kind: 'favorite' | 'reject' | 'album', run: () => void) {
    if (!targets.length) setConfirm('local');
    else if (targets.length < total) setConfirm(kind);
    else run();
  }
  const archive = useArchive();
  const eligible = photos.filter((p) => typeof archive.status(p) === 'boolean');
  const archived = eligible.length > 0 && eligible.every(archive.status);
  const archiveLabel = t(archived ? 'mobile.organize.unarchive' : 'mobile.organize.archiveAction');
  const move = () => void archive.apply(eligible, archived ? 'unarchive' : 'archive');
  const actions: Action[] = [
    ...tools.actions,
    {
      slot: 4,
      disabled: remoteDisabled,
      ...albums.picker,
      run: () => (mixed ? setAlbumTarget('pick') : remote(photos, 'album', albums.picker.run)),
    },
    {
      slot: 1,
      label: t('mobile.actions.favorite'),
      icon: photos.length && favorite.disabled && !favorite.busy ? HeartOff : Heart,
      pressed: viewer && favorite.reading ? (photo?.favorite ?? undefined) : favorite.pressed,
      reading: !!viewer && favorite.reading,
      busy: favorite.busy,
      disabled: remoteDisabled || (!!photos.length && favorite.disabled),
      run: () => remote(favorite.eligible, 'favorite', favorite.toggle),
    },
    {
      slot: review?.active ? undefined : 2,
      icon: Star,
      label: t('mobile.rating.rate'),
      disabled: remoteDisabled || (!needsChoice && !!photos.length && rating.disabled),
      reading: !!viewer && rating.reading,
      pressed: rating.mixed ? 'mixed' : (rating.value ?? 0) > 0,
      expanded: ratingMenu,
      run: () =>
        group && (needsChoice || (total > 1 && rating.eligible.length < total && photos.length))
          ? setCompareRating(true)
          : photos.length
            ? setRatingMenu(true)
            : setConfirm('local'),
    },
  ];
  if (!localViewer || review?.active)
    actions.push({
      ...reject,
      slot: selection && !localViewer ? 3 : review?.active ? 2 : undefined,
      run: () => remote(rating.eligible, 'reject', reject.run),
    });
  if (pins.action) actions.push(pins.action);
  if (photos.length)
    actions.push({
      label: archiveLabel,
      detail: selection && inImmich(eligible.length),
      icon: archived ? ArchiveRestore : Archive,
      disabled: !eligible.length || archive.busy,
      run: () => (selection || viewer?.edited || viewer?.stack ? setConfirm('archive') : move()),
    });
  if (viewer && !viewer.readOnly) {
    const { pinStatus, changePin } = viewer;
    const pinLoading = pinStatus === 'loading';
    const unavailable = pinStatus === 'unavailable';
    const pinned = Array.isArray(pinStatus);
    actions.push({
      icon: pinLoading ? Cloud : unavailable ? CloudOff : pinned ? CloudCheck : CloudDownload,
      label: pinLoading
        ? t('immich.settings.working')
        : unavailable
          ? t('mobile.libraryFailed')
          : t(pinned ? 'mobile.offline.unpin' : 'mobile.offline.pin'),
      busy: pinLoading,
      disabled: unavailable,
      pressed: pinLoading || unavailable ? undefined : pinned,
      run: () => changePin(pinned ? 'unpin' : 'plan'),
    });
  }
  const edit = viewer?.edit ?? localViewer?.edit;
  if (edit)
    actions.push({
      slot: 3,
      icon: SlidersHorizontal,
      label: t('mobile.actions.edit'),
      accessibleName: t(viewer?.stack ? 'mobile.versions.edit' : 'contextMenus.editor.editImage'),
      disabled: viewer?.loadingStack || localViewer?.busy,
      run: edit,
    });
  if (localViewer?.exportPair)
    actions.push({ icon: Download, label: t('mobile.storage.exportPair'), run: localViewer.exportPair });
  if (albums.remove) actions.push(albums.remove);
  const trash: Action = {
    icon: Trash2,
    label: t('mobile.organize.move'),
    disabled: !!props.offline || !eligible.length || archive.busy,
    danger: true,
    detail: selection && inImmich(eligible.length),
    run: () => setConfirm('trash'),
  };
  if (photos.length) actions.push(trash);
  if (single || localViewer || viewer)
    actions.push({
      icon: Info,
      label: t('editor.metadata.title'),
      run: viewer?.info ?? localViewer?.info ?? (() => setInfo(true)),
    });
  const menu = actions.filter((action) => !action.slot);
  if (menu.length || selection)
    actions.push({
      slot: 5,
      icon: Ellipsis,
      label: t('mobile.actions.more'),
      disabled: viewer?.loadingStack || localViewer?.busy,
      expanded: more,
      run: () => setMore(true),
    });
  const shortcuts = actions.filter((action) => action.slot).sort((a, b) => a.slot! - b.slot!);
  const remoteActions = {
    favorite: {
      targets: favorite.eligible,
      label: t('mobile.actions.favorite'),
      run: favorite.toggle,
      disabled: favorite.busy || favorite.disabled,
    },
    reject: { targets: rating.eligible, label: reject.label, run: reject.run, disabled: rating.disabled },
    album: { targets: photos, label: albums.picker.label, run: albums.picker.run, disabled: albums.picker.busy },
    archive: { targets: eligible, label: archiveLabel, run: move, disabled: archive.busy },
    trash: {
      targets: eligible,
      label: t('mobile.organize.trash'),
      run: () => void archive.apply(eligible, 'trash'),
      disabled: trash.disabled,
    },
  };
  const proposal = confirm && confirm !== 'local' ? remoteActions[confirm] : undefined;
  const closeConfirm = () => setConfirm(undefined);
  return (
    <>
      {selection && favorite.pressed === 'mixed' && (
        <p className="text-center text-sm text-muted">{t('mobile.selection.mixed')}</p>
      )}
      {selection && rating.mixed && <p className="text-center text-sm text-muted">{t('mobile.rating.mixed')}</p>}
      <ActionNotices selection={!!selection}>
        {!selection && <ArchiveFeedback />}
        <RatingFeedback selection={!!selection && !localViewer} rating={rating} sharedError={!!sharedError} />
        {!favorite.busy && (favorite.error || favorite.pending || favorite.changed !== undefined) && (
          <ActionFeedback
            message={
              favorite.error
                ? t(favorite.error)
                : favorite.pending
                  ? t('mobile.sync.pending', { defaultValue: t('immich.sync.offline') })
                  : t(favorite.changed ? 'mobile.actions.added' : 'mobile.actions.removed')
            }
            error={!!favorite.error}
            failed={selection && favorite.failed}
            retry={
              favorite.error
                ? () => {
                    if (sharedError) rating.retry();
                    void favorite.retry();
                  }
                : undefined
            }
            undo={favorite.changed !== undefined ? favorite.undo : undefined}
          />
        )}
        {albums.feedback}
      </ActionNotices>
      {info && single && (
        <ActionMenu
          remote={false}
          title={t('editor.metadata.title')}
          name={selectionName(single, group?.local) ?? ''}
          close={() => setInfo(false)}
        >
          <div className="flex items-center gap-3 py-3">
            <div className="size-14 shrink-0 overflow-hidden rounded-control" inert>
              {localFile
                ? group?.local?.tile?.(localFile)
                : single.remote && <Thumbnail scope={props.scope} offline={props.offline} photo={single.remote} />}
            </div>
            <span>
              {uncertain
                ? t('mobile.selection.unclear', { number: 1 })
                : !single.cloud
                  ? t('mobile.selection.localOnly')
                  : localFile
                    ? inImmich(1) + ' · ' + t('mobile.selection.available', { number: 1 })
                    : inImmich(1)}
            </span>
          </div>
        </ActionMenu>
      )}
      {pins.dialog}
      {tools.dialog}
      {albums.dialog}
      {albumTarget && group && mixed && (
        <MixedAlbum
          scope={props.scope}
          offline={!!props.offline}
          assets={photos.map((photo) => photo.id)}
          originals={tools.originals}
          target={albumTarget}
          choose={setAlbumTarget}
          finish={localViewer ? () => setMore(false) : group.finish}
        />
      )}
      {review && (viewer || localViewer) && (
        <RatingControls photo={(viewer ?? localViewer)!.photo} review={review} rate={rate}>
          {localViewer?.context}
          {albums.context && <span className="min-w-0 flex-1 truncate text-sm text-muted">{albums.context}</span>}
        </RatingControls>
      )}
      {compareRating && group && (
        <MixedRating
          items={group.items}
          scope={props.scope}
          local={group.local}
          rating={rating}
          close={() => setCompareRating(false)}
        />
      )}
      {ratingMenu && (
        <ActionMenu
          name={viewer?.photo.originalFileName ?? summary(rating.eligible.length)}
          remote={!!viewer}
          title={t('mobile.rating.rate')}
          close={() => setRatingMenu(false)}
        >
          <Stars rating={rating} rate={rate} />
          <ActionButton action={reject} close={() => setRatingMenu(false)} />
          <ActionButton
            action={{
              icon: RotateCcw,
              label: t('mobile.rating.clear'),
              disabled: rating.disabled,
              run: () => void rating.rate(0),
            }}
            close={() => setRatingMenu(false)}
          />
        </ActionMenu>
      )}
      <div className="bottom-bar immich-shortcuts">
        {shortcuts.map((action) => (
          <ActionButton key={action.slot} action={action} />
        ))}
      </div>
      {confirm === 'local' && (
        <ActionMenu
          remote={false}
          title={uncertain ? t('mobile.selection.unclear', { number: uncertain }) : t('mobile.selection.localOnly')}
          name={t('mobile.selection.count', { number: total })}
          close={closeConfirm}
        >
          <p className="my-3 text-sm">{t('mobile.selection.immichOnly')}</p>
          <button
            className="primary-button bg-marker font-semibold text-canvas"
            onClick={() => {
              closeConfirm();
              setMore(true);
            }}
          >
            {t('mobile.actions.more')}
          </button>
        </ActionMenu>
      )}
      {proposal && (
        <ActionMenu
          name={
            confirm === 'trash' || (confirm === 'archive' && !selection)
              ? proposal.targets.length === 1
                ? proposal.targets[0].originalFileName
                : t('mobile.selection.count', { number: proposal.targets.length })
              : inImmich(proposal.targets.length)
          }
          remote={confirm === 'trash' || (confirm === 'archive' && !selection)}
          title={proposal.label}
          close={closeConfirm}
        >
          {confirm === 'trash' && (
            <p className="my-3 text-sm [overflow-wrap:anywhere]">
              {t('mobile.organize.confirm', { number: proposal.targets.length })}
            </p>
          )}
          {confirm === 'archive' && <p className="my-3 text-sm">{t('mobile.selection.keep')}</p>}
          {total > proposal.targets.length && (
            <p className="my-2 text-sm text-muted">{unchanged(total - proposal.targets.length)}</p>
          )}
          {selection && (
            <ul className="mb-2 max-h-[28dvh] shrink-0 overflow-y-auto text-sm">
              {proposal.targets.map(({ id, originalFileName }) => (
                <li className="[overflow-wrap:anywhere]" key={id}>
                  {originalFileName}
                </li>
              ))}
              {photos
                .filter((item) => !proposal.targets.includes(item))
                .map(({ id, originalFileName }) => (
                  <li className="text-muted [overflow-wrap:anywhere]" key={id}>
                    <span>{t('mobile.organize.excluded')} · </span>
                    <span>{originalFileName}</span>
                  </li>
                ))}
            </ul>
          )}
          <button
            className={
              confirm === 'trash'
                ? 'min-h-touch text-start text-error'
                : 'primary-button bg-marker font-semibold text-canvas'
            }
            disabled={proposal.disabled || !proposal.targets.length}
            onClick={() => {
              closeConfirm();
              proposal.run();
            }}
          >
            {confirm === 'trash'
              ? trash.label
              : confirm === 'archive'
                ? archiveLabel
                : t('mobile.selection.changeOnly')}
          </button>
          <button className="min-h-touch w-full text-start" onClick={closeConfirm}>
            {t('library.header.cancel')}
          </button>
        </ActionMenu>
      )}
      {more && (
        <ActionMenu
          name={
            viewer?.photo.originalFileName ??
            [
              t('mobile.selection.count', { number: total }),
              inImmich(photos.length),
              t('mobile.selection.local', { number: total - photos.length - uncertain }),
              uncertain ? t('mobile.selection.unclear', { number: uncertain }) : undefined,
            ]
              .filter(Boolean)
              .join(' · ')
          }
          remote={!!viewer}
          title={selection ? t('mobile.actions.more') : undefined}
          close={() => setMore(false)}
        >
          {!menu.length && <p className="py-2 text-sm">{t('mobile.openFailed')}</p>}
          {menu.map((action) => (
            <ActionButton key={action.label} action={action} close={() => setMore(false)} />
          ))}
        </ActionMenu>
      )}
    </>
  );
}

function MixedAlbum({
  scope,
  offline,
  assets,
  originals,
  target,
  choose,
  finish,
}: {
  scope: string;
  offline: boolean;
  assets: string[];
  originals: SelectionOriginal[];
  target: AlbumTarget | 'pick';
  choose: (target?: AlbumTarget) => void;
  finish: () => void;
}) {
  const { t } = useTranslation();
  const { uploads, enqueue } = useTransfers();
  const close = () => choose();
  const paths = originals.map((file) => file.path);
  const plan = overlap(uploads?.jobs() ?? [], originals);
  const number = plan.added;
  const total = new Set(assets).size + plan.added + plan.queued;
  const start = (album: AlbumTarget) => {
    if (uploads?.scope !== scope) return;
    void enqueue(paths, { album: { ...album, assets }, files: originalFiles(originals) }).then((accepted) => {
      if (accepted) {
        close();
        finish();
      }
    });
  };
  if (target === 'pick') return <AlbumTargetPicker scope={scope} offline={offline} choose={choose} close={close} />;
  return (
    <ActionMenu
      remote={false}
      title={t(plan.queued ? 'mobile.transfers.destination' : 'mobile.albumTarget.confirm')}
      close={close}
      full={!!plan.queued}
    >
      <div className="mt-2 flex flex-col gap-3 text-[0.9375rem] [overflow-wrap:anywhere]">
        {plan.queued ? (
          <>
            <TransferSummary paths={paths} options={{ source: target.name, cover: plan.owners[0].cover }} />
            <OverlapSummary plan={plan} name={target.name} />
          </>
        ) : (
          <TransferNote
            Icon={CloudUpload}
            title={t('mobile.albumTarget.local', { number, total })}
            detail={t(number === 1 ? 'mobile.albumTarget.original' : 'mobile.albumTarget.originals')}
          />
        )}
        <p className="mb-2 text-muted">
          {t(total === 1 ? 'mobile.albumTarget.one' : 'mobile.albumTarget.all', { total, name: target.name })}
        </p>
        <button
          className="primary-button bg-marker font-semibold text-canvas"
          disabled={uploads?.scope !== scope}
          onClick={() => start(target)}
        >
          {plan.queued
            ? t('mobile.transfers.addToAlbum', { number, total })
            : t('mobile.albumTarget.upload', { number })}
        </button>
        <button className="primary-button" onClick={close}>
          {t('library.header.cancel')}
        </button>
      </div>
    </ActionMenu>
  );
}

function ActionButton({ action, close }: { action: Action; close?: () => void }) {
  const spinning = action.busy && !action.reading;
  const Icon = spinning ? LoaderCircle : action.icon;
  return (
    <button
      style={action.slot && { gridColumn: action.slot }}
      aria-label={action.accessibleName ?? (action.detail ? action.label : undefined)}
      aria-busy={action.reading || action.busy}
      data-reading={action.reading}
      aria-pressed={action.pressed}
      aria-expanded={action.expanded}
      aria-haspopup={action.expanded !== undefined ? 'dialog' : undefined}
      disabled={action.disabled || action.busy}
      onClick={() => {
        close?.();
        action.run();
      }}
      className={
        action.slot
          ? 'flex min-h-touch flex-col items-center justify-center gap-1 py-1 leading-tight [overflow-wrap:anywhere] aria-pressed:text-marker' +
            (action.icon === SlidersHorizontal ? ' rounded-xl bg-control active:bg-line' : '')
          : 'flex min-h-touch w-full items-center gap-3 text-start [overflow-wrap:anywhere]' +
            (action.detail ? ' shrink-0 py-2.5' : '') +
            (action.danger ? ' mt-2 border-t border-line pt-2 text-error' : '')
      }
    >
      <Icon
        aria-hidden
        size={20}
        className={spinning ? 'shrink-0 animate-spin' : 'shrink-0'}
        fill={action.pressed === true && action.slot ? 'currentColor' : 'none'}
      />
      <span>
        {action.label}
        {action.detail && <span className="mt-1 block text-sm text-muted">{action.detail}</span>}
      </span>
    </button>
  );
}
