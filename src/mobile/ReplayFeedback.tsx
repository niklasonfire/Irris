import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ActionFeedback } from './ImmichActionUI';
import { acknowledgeFailure, connectionMessage, nextFailure, type ReplayFailure } from './immichMutations';

// A viewer or a picker is a native modal. Present each account's failures
// once in the current layer, also when the affected copy has disappeared.
export function ReplayFeedback({ scope }: { scope: string }) {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<{ failure: ReplayFailure; host: Element }>();
  useEffect(() => {
    if (notice) {
      void acknowledgeFailure(notice.failure).catch(() => {});
      const timer = window.setTimeout(() => setNotice(undefined), 6000);
      return () => window.clearTimeout(timer);
    }
    let active = true;
    function load() {
      if (document.hidden) return;
      void nextFailure(scope)
        .then((failure) => {
          if (!active || !failure || document.hidden) return;
          active = false;
          const host = Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? document.body;
          setNotice({ failure, host });
        })
        .catch(() => {});
    }
    load();
    window.addEventListener('immich-failure', load);
    document.addEventListener('visibilitychange', load);
    return () => {
      active = false;
      window.removeEventListener('immich-failure', load);
      document.removeEventListener('visibilitychange', load);
    };
  }, [scope, notice]);
  if (!notice) return null;
  const { failure, host } = notice;
  const message =
    connectionMessage(failure.reason) ??
    (failure.property === 'rating' ? 'mobile.rating.failed' : 'mobile.album.failed');
  return createPortal(
    <div className="pointer-events-none fixed inset-x-4 top-[calc(3.75rem+env(safe-area-inset-top))] z-[100] text-ink">
      <ActionFeedback error message={t(message) + ' · ' + failure.name} />
    </div>,
    host,
  );
}
