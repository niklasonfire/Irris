import { invoke } from '@tauri-apps/api/core';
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
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlbumPicker, usePhotoAlbums } from './AlbumPicker';
import type { Photo } from './ImmichThumbnail';

export type PinStatus = string[] | null | 'loading' | 'unavailable';

interface Props {
  scope: string;
  photo: Photo;
  offline?: boolean;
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
  pressed?: boolean;
  expanded?: boolean;
  run: () => void;
}

interface Favorite {
  value?: boolean;
  busy?: boolean;
  error?: string;
  changed?: boolean;
}

// Reopening an asset while its PATCH is outstanding must not overtake that write.
const writes = new Map<string, Promise<boolean>>();

function favoriteError(reason: unknown) {
  switch (reason) {
    case 'unauthorized':
    case 'forbidden':
      return `mobile.connection.${reason}` as const;
    case 'not-owned':
      return 'mobile.actions.notOwned';
    case 'offline':
      return 'mobile.disconnected';
    default:
      return 'mobile.actions.failed';
  }
}

function useFavorite(scope: string, assetId: string, offline: boolean) {
  const { t } = useTranslation();
  const key = JSON.stringify([scope, assetId]);
  const [state, setState] = useState<Favorite>({ busy: true });
  const [revision, refresh] = useState(0);
  const sequence = useRef(0);

  useEffect(() => {
    if (offline) return;
    const request = ++sequence.current;
    setState({ busy: true });
    async function read() {
      await writes.get(key)?.catch(() => undefined);
      if (request !== sequence.current) return;
      try {
        const value = await invoke<boolean>('mobile_immich_favorite', { scope, assetId });
        if (typeof value !== 'boolean') throw new Error();
        if (request === sequence.current) setState({ value });
      } catch (reason) {
        if (request === sequence.current) setState({ error: t(favoriteError(reason)) });
      }
    }
    void read();
    return () => {
      sequence.current++;
    };
  }, [scope, assetId, key, offline, revision, t]);

  async function toggle() {
    if (offline || state.value === undefined || state.busy || state.error || writes.has(key)) return;
    const request = ++sequence.current;
    const favorite = !state.value;
    setState({ value: state.value, busy: true });
    const write = invoke<boolean>('mobile_immich_favorite', { scope, assetId, favorite });
    writes.set(key, write);
    try {
      const value = await write;
      if (request !== sequence.current) return;
      if (value !== favorite) throw new Error();
      setState({ value, changed: true });
    } catch (reason) {
      if (request !== sequence.current) return;
      const denied = reason === 'forbidden' || reason === 'unauthorized';
      // A lost response may follow a successful write. Don't claim a value in that case.
      setState({ value: denied ? state.value : undefined, error: t(favoriteError(reason)) });
    } finally {
      writes.delete(key);
    }
  }

  useEffect(() => {
    if (!state.changed) return;
    const timer = window.setTimeout(() => setState({ value: state.value }), 5000);
    return () => window.clearTimeout(timer);
  }, [state]);

  return { state: offline ? {} : state, toggle, retry: () => refresh((version) => version + 1) };
}

export function ImmichActions({
  scope,
  photo,
  offline,
  stack,
  loadingStack,
  edit,
  pinStatus,
  changePin,
  more,
  setMore,
}: Props) {
  const { t } = useTranslation();
  const { state: favorite, toggle, retry } = useFavorite(scope, photo.id, !!offline);
  const pinLoading = pinStatus === 'loading';
  const unavailable = pinStatus === 'unavailable';
  const pinned = Array.isArray(pinStatus);
  const membership = usePhotoAlbums(scope, photo.id, !!offline);
  const [picker, setPicker] = useState(false);
  const actions: Action[] = [
    {
      slot: 1,
      label: t('mobile.actions.favorite'),
      icon: offline || (favorite.error && favorite.value === undefined) ? HeartOff : Heart,
      pressed: favorite.value,
      busy: favorite.busy,
      disabled: loadingStack || !!offline || !!favorite.error || favorite.value === undefined,
      run: toggle,
    },
    {
      slot: 4,
      icon: Album,
      label: t('immich.export.album'),
      disabled: loadingStack,
      expanded: more && picker,
      run: () => {
        setPicker(true);
        setMore(true);
      },
    },
    {
      slot: 5,
      icon: Ellipsis,
      label: t('mobile.actions.more'),
      disabled: loadingStack,
      expanded: more && !picker,
      run: () => {
        setPicker(false);
        setMore(true);
      },
    },
    {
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
    },
  ];
  if (edit)
    actions.push({
      slot: 3,
      icon: SlidersHorizontal,
      label: t('mobile.actions.edit'),
      accessibleName: t(stack ? 'mobile.versions.edit' : 'contextMenus.editor.editImage'),
      disabled: loadingStack,
      run: edit,
    });
  const shortcuts = actions.filter((action) => action.slot).sort((a, b) => a.slot! - b.slot!);
  return (
    <>
      {(favorite.changed || favorite.error) && (
        <div
          role={favorite.error ? 'alert' : 'status'}
          className="action-feedback absolute inset-x-4 top-[calc(env(safe-area-inset-top)+64px)] z-20 mx-auto flex w-fit items-center gap-2 rounded-control bg-sheet/95 px-3 py-1 text-start text-sm [overflow-wrap:anywhere]"
        >
          {favorite.error ?? t(favorite.value ? 'mobile.actions.added' : 'mobile.actions.removed')}
          <button className="max-w-[48%] shrink-0 px-1 font-semibold" onClick={favorite.changed ? toggle : retry}>
            {t(favorite.changed ? 'library.filterExit.undo' : 'ui.errors.retry')}
          </button>
        </div>
      )}
      {membership.notice && <div role={membership.notice.error ? 'alert' : 'status'}>{membership.notice.message}</div>}
      {membership.context && <span className="truncate text-sm text-muted">{membership.context}</span>}
      <div className="bottom-bar grid w-full auto-cols-fr grid-flow-col px-2">
        {shortcuts.map((action) => (
          <ActionButton key={action.slot} action={action} />
        ))}
      </div>
      {more && picker && (
        <ActionMenu title={t('mobile.album.select')} name={photo.originalFileName} close={() => setMore(false)}>
          <AlbumPicker close={() => setMore(false)} scope={scope} offline={!!offline} membership={membership} />
        </ActionMenu>
      )}
      {more && !picker && (
        <ActionMenu name={photo.originalFileName} close={() => setMore(false)}>
          {actions
            .filter((action) => !action.slot)
            .map((action) => (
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
          : 'flex min-h-touch w-full items-center gap-3 text-start [overflow-wrap:anywhere]'
      }
    >
      <Icon
        aria-hidden
        size={20}
        className={action.busy ? 'shrink-0 animate-spin' : 'shrink-0'}
        fill={action.pressed && action.slot ? 'currentColor' : 'none'}
      />
      <span>{action.label}</span>
    </button>
  );
}

function ActionMenu({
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
    return () => element.close();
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
