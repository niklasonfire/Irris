import { useFavorites } from './useFavorites';
import {
  Album,
  Cloud,
  CloudCheck,
  CloudDownload,
  CloudOff,
  Ellipsis,
  Heart,
  HeartOff,
  LoaderCircle,
  SlidersHorizontal,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlbumPicker, usePhotoAlbums } from './AlbumPicker';
import type { Photo } from './ImmichThumbnail';

export type PinStatus = string[] | null | 'loading' | 'unavailable';

type Props = {
  scope: string;
  offline?: boolean;
  albumId?: string;
} & ({ photos: Photo[] } | ViewerActions);

interface ViewerActions {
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
  const { t } = useTranslation();
  const selection = 'photos' in props ? props.photos : undefined;
  const viewer = 'photo' in props ? props : undefined;
  const photo = viewer?.photo;
  const photos = useMemo(() => selection ?? [photo!], [selection, photo]);
  const [selectionMore, setSelectionMore] = useState(false);
  const more = viewer?.more ?? selectionMore;
  const setMore = viewer?.setMore ?? setSelectionMore;
  const favorite = useFavorites(props.scope, photos, !!props.offline);
  const membership = usePhotoAlbums(props.scope, photos[0].id, !!props.offline);
  const [picker, setPicker] = useState(false);
  const actions: Action[] = [
    {
      slot: 4,
      icon: Album,
      label: t('immich.export.album'),
      disabled: viewer?.loadingStack || !!selection,
      busy: membership.busy,
      expanded: more && picker,
      run: () => {
        setPicker(true);
        setMore(true);
      },
    },
    {
      slot: 1,
      label: t('mobile.actions.favorite'),
      icon: favorite.disabled && !favorite.busy ? HeartOff : Heart,
      pressed: favorite.pressed,
      busy: favorite.busy,
      disabled: viewer?.loadingStack || favorite.disabled,
      run: favorite.toggle,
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
  const menu = actions.filter((action) => !action.slot);
  if (menu.length)
    actions.push({
      slot: 5,
      icon: Ellipsis,
      label: t('mobile.actions.more'),
      disabled: viewer?.loadingStack,
      expanded: more && !picker,
      run: () => {
        setPicker(false);
        setMore(true);
      },
    });
  const shortcuts = actions.filter((action) => action.slot).sort((a, b) => a.slot! - b.slot!);
  return (
    <>
      {selection && favorite.pressed === 'mixed' && (
        <p className="text-center text-sm text-muted">{t('mobile.selection.mixed')}</p>
      )}
      {!favorite.busy && (favorite.error || favorite.pending || favorite.changed !== undefined) && (
        <ActionFeedback
          selection={!!selection}
          message={
            favorite.error
              ? t(favorite.error)
              : favorite.pending
                ? t('mobile.sync.pending', { defaultValue: t('immich.sync.offline') })
                : t(favorite.changed ? 'mobile.actions.added' : 'mobile.actions.removed')
          }
          error={!!favorite.error}
          failed={selection && favorite.failed}
          retry={favorite.error ? favorite.retry : undefined}
          undo={favorite.changed !== undefined ? favorite.undo : undefined}
        />
      )}
      {membership.notice && <ActionFeedback selection={!!selection} {...membership.notice} />}
      {viewer && membership.context && <span className="truncate text-sm text-muted">{membership.context}</span>}
      <div className="bottom-bar grid w-full auto-cols-fr grid-flow-col px-2">
        {shortcuts.map((action) => (
          <ActionButton key={action.slot} action={action} />
        ))}
      </div>
      {more && (
        <ActionMenu
          title={picker ? t('mobile.album.select') : undefined}
          name={viewer?.photo.originalFileName ?? t('mobile.selection.count', { number: photos.length })}
          close={() => setMore(false)}
        >
          {picker ? (
            <AlbumPicker
              close={() => setMore(false)}
              scope={props.scope}
              offline={!!props.offline}
              membership={membership}
            />
          ) : (
            menu.map((action) => <ActionButton key={action.label} action={action} close={() => setMore(false)} />)
          )}
        </ActionMenu>
      )}
    </>
  );
}

interface Feedback {
  selection?: boolean;
  message: string;
  error?: boolean;
  failed?: Photo[];
  undo?: () => void;
  retry?: () => void;
}

export function ActionFeedback({ selection, message, error, failed, undo, retry }: Feedback) {
  const { t } = useTranslation();
  return (
    <div
      role={error ? 'alert' : 'status'}
      className={
        'action-feedback mx-auto flex w-fit max-w-full items-center gap-2 rounded-control bg-sheet/95 px-3 py-1 text-start text-sm [overflow-wrap:anywhere]' +
        (selection
          ? ' max-h-[28dvh] shrink-0 overflow-y-auto'
          : ' absolute inset-x-4 top-[calc(env(safe-area-inset-top)+64px)] z-20')
      }
    >
      <span className="min-w-0">
        {message}
        {!!failed?.length && (
          <span className="block truncate">
            {failed[0].originalFileName}
            {failed.length > 1 && ' +' + (failed.length - 1)}
          </span>
        )}
      </span>
      {(retry || undo) && (
        <div className="flex max-w-[48%] shrink-0 flex-wrap justify-end gap-x-2 font-semibold">
          {retry && (
            <button className="px-1" onClick={retry}>
              {t('ui.errors.retry')}
            </button>
          )}
          {undo && (
            <button className="px-1" onClick={undo}>
              {t('library.filterExit.undo')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ActionButton({ action, close }: { action: Action; close?: () => void }) {
  const Icon = action.busy ? LoaderCircle : action.icon;
  return (
    <button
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
          ? 'flex min-h-touch flex-col items-center justify-center gap-1 px-1 py-1 text-xs leading-tight [overflow-wrap:anywhere] aria-pressed:text-marker' +
            (action.slot === 3 ? ' rounded-xl bg-control' : '')
          : 'flex min-h-touch w-full items-center gap-3 text-start [overflow-wrap:anywhere]'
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

export function ActionMenu({
  title,
  name,
  close,
  children,
}: {
  title?: string;
  name: string;
  close: () => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    function back(event: Event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    }
    window.addEventListener('mobile-back', back, true);
    return () => {
      element.close();
      window.removeEventListener('mobile-back', back, true);
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title ?? t('mobile.actions.title')}
      className="safe-area fixed inset-0 size-full max-h-none max-w-none items-end justify-center bg-black/50 text-ink open:flex"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="sheet-panel overflow-y-auto text-start">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg [overflow-wrap:anywhere]">{title ?? t('mobile.actions.title')}</h2>
          <button className="icon-button" aria-label={t('modals.culling.close')} onClick={close}>
            <X size={20} />
          </button>
        </div>
        <p className="mb-1 border-b border-line pb-3 text-sm text-muted [overflow-wrap:anywhere]">
          {name} · {'Immich'}
        </p>
        {children}
      </div>
    </dialog>
  );
}
