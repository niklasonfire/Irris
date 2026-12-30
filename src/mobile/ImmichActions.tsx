import { useAlbumActions } from './AlbumPicker';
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
  Ellipsis,
  Flag,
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
import type { Photo } from './ImmichThumbnail';

export type PinStatus = string[] | null | 'loading' | 'unavailable';

type Props = {
  scope: string;
  offline?: boolean;
  albumId?: string;
} & ({ photos: Photo[] } | ViewerActions);

interface ViewerActions {
  review: Review;
  photo: Photo;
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
  accessibleName?: string;
  disabled?: boolean;
  busy?: boolean;
  pressed?: boolean | 'mixed';
  expanded?: boolean;
  run: () => void;
}

export function ImmichActions(props: Props) {
  const view = useContext(ArchiveView);
  const archive = useArchive();
  const { t } = useTranslation();
  if (view === 'trash') {
    const photos = 'photos' in props ? props.photos : [props.photo];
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
  const photos = useMemo(() => selection ?? [photo!], [selection, photo]);
  const [selectionMore, setSelectionMore] = useState(false);
  const more = viewer?.more ?? selectionMore;
  const setMore = viewer?.setMore ?? setSelectionMore;
  const favorite = useFavorites(props.scope, photos, !!props.offline);
  const albums = useAlbumActions(props.scope, photos, !!props.offline, !!selection, props.albumId);
  const { rating } = props;
  const sharedError =
    favorite.error &&
    favorite.error === rating.error &&
    favorite.failed.length === rating.failed.length &&
    favorite.failed.every((photo, index) => rating.failed[index].id === photo.id);

  const review = viewer?.review;
  const advance = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    if (review?.active && review.auto && !viewer?.loadingStack && !more) advance.current = review.advance;
    return () => {
      advance.current = undefined;
    };
  });
  async function rate(value: Rating) {
    setRatingMenu(false);
    const auto = review?.active && review.auto && value !== 0;
    if ((await rating.rate(value)) && auto) advance.current?.();
  }
  const [ratingMenu, setRatingMenu] = useState(false);
  const reject: Action = {
    icon: Flag,
    label: t('library.duplicates.reject'),
    disabled: viewer?.loadingStack || rating.disabled,
    pressed: rating.mixedRejection ? 'mixed' : rating.value === -1,
    run: () => void rate(rating.value === -1 ? 0 : -1),
  };
  const [confirm, setConfirm] = useState<Photo[]>();
  const archive = useArchive();
  const eligible = photos.filter((p) => typeof archive.status(p) === 'boolean');
  const archived = eligible.length > 0 && eligible.every(archive.status);
  const actions: Action[] = [
    { slot: 4, disabled: viewer?.loadingStack, ...albums.picker },
    {
      slot: 1,
      label: t('mobile.actions.favorite'),
      icon: favorite.disabled && !favorite.busy ? HeartOff : Heart,
      pressed: favorite.pressed,
      busy: favorite.busy,
      disabled: viewer?.loadingStack || favorite.disabled,
      run: favorite.toggle,
    },
    {
      slot: review?.active ? undefined : 2,
      icon: Star,
      label: t('mobile.rating.rate'),
      disabled: viewer?.loadingStack || rating.disabled,
      pressed: rating.mixed ? 'mixed' : (rating.value ?? 0) > 0,
      expanded: ratingMenu,
      run: () => setRatingMenu(true),
    },
    { ...reject, slot: selection ? 3 : review?.active ? 2 : undefined },
    {
      label: t(archived ? 'mobile.organize.unarchive' : 'mobile.organize.archiveAction'),
      icon: archived ? ArchiveRestore : Archive,
      disabled: !eligible.length || archive.busy,
      run: () => void archive.apply(eligible, archived ? 'unarchive' : 'archive'),
    },
  ];
  if (viewer) {
    const { loadingStack, pinStatus, changePin, stack, edit } = viewer;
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
    if (edit)
      actions.push({
        slot: 3,
        icon: SlidersHorizontal,
        label: t('mobile.actions.edit'),
        accessibleName: t(stack ? 'mobile.versions.edit' : 'contextMenus.editor.editImage'),
        disabled: loadingStack,
        run: edit,
      });
  }
  if (albums.remove) actions.push(albums.remove);
  const trash: Action = {
    icon: Trash2,
    label: t('mobile.organize.move'),
    disabled: !!props.offline || !eligible.length || archive.busy,
    danger: true,
    run: () => setConfirm(eligible),
  };
  actions.push(trash);
  const menu = actions.filter((action) => !action.slot);
  if (menu.length)
    actions.push({
      slot: 5,
      icon: Ellipsis,
      label: t('mobile.actions.more'),
      disabled: viewer?.loadingStack,
      expanded: more,
      run: () => setMore(true),
    });
  const shortcuts = actions.filter((action) => action.slot).sort((a, b) => a.slot! - b.slot!);
  return (
    <>
      {selection && favorite.pressed === 'mixed' && (
        <p className="text-center text-sm text-muted">{t('mobile.selection.mixed')}</p>
      )}
      {selection && rating.mixed && <p className="text-center text-sm text-muted">{t('mobile.rating.mixed')}</p>}
      <ActionNotices selection={!!selection}>
        {!selection && <ArchiveFeedback />}
        <RatingFeedback selection={!!selection} rating={rating} sharedError={!!sharedError} />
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
      {albums.dialog}
      {viewer && (
        <RatingControls photo={viewer.photo} review={viewer.review} rate={rate}>
          {albums.context && <span className="min-w-0 flex-1 truncate text-sm text-muted">{albums.context}</span>}
        </RatingControls>
      )}
      {ratingMenu && (
        <ActionMenu
          name={viewer?.photo.originalFileName ?? t('mobile.selection.count', { number: photos.length })}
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
      {confirm && (
        <ActionMenu
          name={
            confirm.length === 1 ? confirm[0].originalFileName : t('mobile.selection.count', { number: confirm.length })
          }
          title={t('mobile.organize.trash')}
          close={() => setConfirm(undefined)}
        >
          <p className="my-3 text-sm [overflow-wrap:anywhere]">
            {t('mobile.organize.confirm', { number: confirm.length })}
          </p>
          {photos.length > 1 && (
            <ul className="mb-2 max-h-[28dvh] shrink-0 overflow-y-auto text-sm">
              {confirm.map(({ id, originalFileName }) => (
                <li className="[overflow-wrap:anywhere]" key={id}>
                  {originalFileName}
                </li>
              ))}
              {photos
                .filter((item) => !confirm.includes(item))
                .map(({ id, originalFileName }) => (
                  <li className="text-muted [overflow-wrap:anywhere]" key={id}>
                    <span>{t('mobile.organize.excluded')} · </span>
                    <span>{originalFileName}</span>
                  </li>
                ))}
            </ul>
          )}
          <ActionButton
            action={{ ...trash, run: () => void archive.apply(confirm, 'trash') }}
            close={() => setConfirm(undefined)}
          />
          <button className="min-h-touch w-full text-start" onClick={() => setConfirm(undefined)}>
            {t('library.header.cancel')}
          </button>
        </ActionMenu>
      )}
      {more && (
        <ActionMenu
          name={viewer?.photo.originalFileName ?? t('mobile.selection.count', { number: photos.length })}
          close={() => setMore(false)}
        >
          {menu.map((action) => (
            <ActionButton key={action.label} action={action} close={() => setMore(false)} />
          ))}
        </ActionMenu>
      )}
    </>
  );
}

function ActionButton({ action, close }: { action: Action; close?: () => void }) {
  const Icon = action.busy ? LoaderCircle : action.icon;
  return (
    <button
      style={action.slot && { gridColumn: action.slot }}
      aria-label={action.accessibleName}
      aria-busy={action.busy}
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
            (action.slot === 3 ? ' rounded-xl bg-control' : '')
          : 'flex min-h-touch w-full items-center gap-3 text-start [overflow-wrap:anywhere]' +
            (action.danger ? ' mt-2 border-t border-line pt-2 text-error' : '')
      }
    >
      <Icon
        aria-hidden
        size={20}
        className={action.busy ? 'shrink-0 animate-spin' : 'shrink-0'}
        fill={action.pressed === true && action.slot ? 'currentColor' : 'none'}
      />
      <span>{action.label}</span>
    </button>
  );
}
