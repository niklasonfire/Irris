import { X } from 'lucide-react';
import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Photo } from './ImmichThumbnail';

export interface ActionNotice {
  message: string;
  error?: boolean;
  failed?: Photo[];
  undo?: () => void;
  retry?: () => void;
}

export function ActionNotices({ selection, children }: { selection?: boolean; children: React.ReactNode }) {
  return (
    <div
      className={
        'action-notices flex flex-col gap-1 overflow-y-auto empty:hidden' +
        (selection
          ? ' max-h-[28dvh] shrink-0'
          : ' absolute inset-x-4 top-[calc(env(safe-area-inset-top)+64px)] z-20 max-h-[35dvh]')
      }
    >
      {children}
    </div>
  );
}

export function ActionFeedback({ message, error, failed, undo, retry }: ActionNotice) {
  const { t } = useTranslation();
  return (
    <div
      role={error ? 'alert' : 'status'}
      className="action-feedback mx-auto flex w-fit max-w-full shrink-0 items-center gap-2 rounded-control bg-sheet/95 px-3 py-1 text-start text-sm [overflow-wrap:anywhere] before:shrink-0"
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
        <div className="flex max-w-[42vw] shrink-0 flex-wrap justify-end gap-x-2 font-semibold">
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

export function ActionMenu({
  name,
  remote = true,
  full = false,
  title,
  close,
  children,
}: {
  name?: string;
  remote?: boolean;
  full?: boolean;
  title?: string;
  close: () => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useEffectEvent(close);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    function back(event: Event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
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
      <div
        className={
          full
            ? 'flex size-full flex-col overflow-y-auto bg-canvas p-4 text-start'
            : 'sheet-panel overflow-y-auto text-start' + (remote ? '' : ' max-h-[94%] rounded-t-2xl pt-2.5')
        }
      >
        {!remote && !full && <span aria-hidden className="mx-auto h-1 w-9 shrink-0 rounded-full bg-white/25" />}
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{title ?? t('mobile.actions.title')}</h2>
          <button className="icon-button" aria-label={t('modals.culling.close')} onClick={close}>
            <X size={20} />
          </button>
        </div>
        {name && (
          <p className="mb-1 border-b border-line pb-3 text-sm text-muted [overflow-wrap:anywhere]">
            {name}
            {remote && ' · Immich'}
          </p>
        )}
        {children}
      </div>
    </dialog>
  );
}
