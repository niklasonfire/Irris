import { useArchive, ArchiveView } from './ImmichArchive';
import { ActionFeedback, ActionMenu } from './ImmichActionUI';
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
  Heart,
  HeartOff,
  LoaderCircle,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';
import { useContext, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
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
    );
  }
  return <PhotoActions {...props} />;
}

function PhotoActions(props: Props) {
  const { t } = useTranslation();
  const selection = 'photos' in props ? props.photos : undefined;
  const viewer = 'photo' in props ? props : undefined;
  const photo = viewer?.photo;
  const photos = useMemo(() => selection ?? [photo!], [selection, photo]);
  const [selectionMore, setSelectionMore] = useState(false);
  const more = viewer?.more ?? selectionMore;
  const setMore = viewer?.setMore ?? setSelectionMore;
  const favorite = useFavorites(props.scope, photos, !!props.offline);
  const [confirm, setConfirm] = useState<Photo[]>();
  const archive = useArchive();
  const eligible = photos.filter((p) => typeof archive.status(p) === 'boolean');
  const archived = eligible.length > 0 && eligible.every(archive.status);
  const actions: Action[] = [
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
      <div className="bottom-bar grid w-full auto-cols-fr grid-flow-col px-2">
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
