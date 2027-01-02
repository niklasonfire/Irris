import { ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { MenuScreen } from './MobileNavigation';
import { UploadDetails } from './OriginalUploads';
import type { Acceptance } from './uploadQueue';
import type { Queue } from './useUploads';

export type Receipt = { owner: Queue } & ({ result: Acceptance } | { error: 'source' | 'storage' });

export function TransferFeedback({ receipt, dismiss }: { receipt: Receipt; dismiss: () => void }) {
  const { t } = useTranslation();
  const [id, open] = useState<string>();
  const [host, setHost] = useState<Element>();
  const dialog = useRef<HTMLDialogElement>(null);
  const queue = receipt.owner;
  const job = queue.jobs().find((entry) => entry.id === id);
  const result = 'result' in receipt ? receipt.result : undefined;
  useEffect(() => {
    if (id) return;
    // A native dialog is a separate top layer. Keep the link within the
    // originating viewer, including after the confirmation sheet closes.
    const frame = requestAnimationFrame(() =>
      setHost(Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? document.body),
    );
    const timer = window.setTimeout(dismiss, 8000);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [receipt, id, dismiss]);
  useLayoutEffect(() => {
    if (!id) return;
    const node = dialog.current;
    if (!node) return dismiss();
    node.showModal();
    function close(e: Event) {
      if (node?.querySelector('dialog[open]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      dismiss();
    }
    window.addEventListener('mobile-back', close, true);
    return () => {
      node.close();
      window.removeEventListener('mobile-back', close, true);
    };
  }, [id, dismiss]);
  if (job)
    return createPortal(
      <dialog
        ref={dialog}
        onCancel={dismiss}
        className="safe-area fixed inset-0 size-full max-h-none max-w-none flex-col bg-canvas text-ink open:flex"
      >
        <MenuScreen page="transfer" hidden={false} back={dismiss}>
          <UploadDetails job={job} queue={queue} close={dismiss} photos={dismiss} />
        </MenuScreen>
      </dialog>,
      host?.isConnected ? host : document.body,
    );
  if (!host) return null;
  return createPortal(
    <div
      role={result ? 'status' : 'alert'}
      className="fixed inset-x-4 top-[calc(3.75rem+env(safe-area-inset-top))] z-[100] mx-auto max-h-[45dvh] max-w-lg overflow-y-auto rounded-lg bg-sheet p-3 text-sm text-ink shadow-lg [overflow-wrap:anywhere]"
    >
      {result ? (
        <>
          <p>{t('mobile.transfers.accepted', { added: result.added, queued: result.queued })}</p>
          {result.ids.map((key) => {
            const target = queue.jobs().find((entry) => entry.id === key);
            return (
              target && (
                <button
                  key={key}
                  className="flex min-h-touch w-full items-center justify-between gap-3 text-start font-semibold text-marker"
                  onClick={() => open(key)}
                >
                  {t('mobile.transfers.title')} · {target.source ?? target.album?.name ?? t('mobile.compare.device')} ·{' '}
                  {target.items.length}
                  <ChevronRight className="shrink-0" size={18} />
                </button>
              )
            );
          })}
        </>
      ) : (
        <button className="min-h-touch text-start text-error" onClick={dismiss}>
          {t('error' in receipt && receipt.error === 'source' ? 'mobile.device.original' : 'mobile.album.storage')}
        </button>
      )}
    </div>,
    host,
  );
}
