import { CheckCircle } from 'lucide-react';
import { createContext, useContext, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { syncError } from './ImmichConflict';
import type { Queue } from './useUploads';
import type { TransferOptions } from './uploadQueue';

export const Transfers = createContext<{
  uploads?: Queue;
  enqueue: (paths: string[], options?: TransferOptions) => void;
} | null>(null);

export const useTransfers = () => useContext(Transfers)!;

export function UploadList({ queue, close }: { queue: Queue; close: () => void }) {
  const { t } = useTranslation();
  const items = useSyncExternalStore(queue.subscribe, queue.jobs).flatMap((job) => job.items);
  const completed = items.filter(({ status }) => status !== 'queued' && status !== 'uploading').length;
  const failed = items.filter(({ status }) => status === 'failed').length;
  return (
    <section className="px-gutter text-sm">
      <div className="sticky top-0 z-10 bg-canvas py-2">
        <div className="flex min-h-touch items-center justify-between gap-2">
          <span role="status">
            {t('video.jobs.kinds.upload')} · {completed} / {items.length}
            {failed > 0 && (
              <span className="block text-error">{t('library.aiJobs.failed', { failedCount: failed })}</span>
            )}
          </span>
          <button onClick={close} className="min-h-touch rounded-control bg-control px-gutter text-accent">
            {t('modals.collage.close')}
          </button>
        </div>
        <progress
          className="w-full accent-accent"
          value={completed}
          max={items.length}
          aria-label={t('video.jobs.kinds.upload')}
        />
      </div>
      <ol className="divide-y divide-control">
        {items.map((item, index) => (
          <li key={item.path} className="flex min-h-touch items-center gap-3 py-2">
            <span className="text-muted tabular-nums">{index + 1}</span>
            <bdi className="min-w-0 flex-1 break-all">{item.path.slice(item.path.lastIndexOf('/') + 1)}</bdi>
            <div className="max-w-[50%] text-end">
              {item.status === 'queued' && <span className="text-muted">{t('library.aiJobs.queuedItem')}</span>}
              {item.status === 'uploading' && (
                <span className="text-accent">{t('video.export.uploading', { percent: item.percent })}</span>
              )}
              {item.status === 'failed' && (
                <>
                  <div className="text-error">{t(syncError(item.error) ?? 'mobile.diagnostics.failed')}</div>
                  <button className="min-h-touch px-gutter text-accent" onClick={() => void queue.retry(item.path)}>
                    {t('ui.errors.retry')}
                  </button>
                </>
              )}
              {item.status === 'existing' && t('library.navigator.alreadyInAlbum', { name: 'Immich' })}
              {item.status === 'uploaded' && (
                <CheckCircle className="text-accent" aria-label={t('library.importCatalog.done')} />
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
