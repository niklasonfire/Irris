import { CheckCircle, CircleAlert, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ImportProgress } from './photoImport';

export interface ImportBatch {
  total: number;
  items: ImportProgress[];
}

export function ImportResults({ batch, close }: { batch: ImportBatch; close: () => void }) {
  const { t } = useTranslation();
  const { total, items } = batch;
  const latest = items.at(-1);
  const current = latest?.status === 'copying' ? latest : undefined;
  const completed = current ? current.index : items.length;
  const done = completed === total;
  const saved = done ? items.filter((item) => item.status === 'saved').length : 0;
  return (
    <section className="px-gutter text-sm">
      <div className="sticky top-0 z-10 bg-canvas py-2">
        <div className="flex min-h-touch items-center justify-between gap-2">
          <span role="status">
            {done ? t('library.importCatalog.done') : t('library.status.importing', { current: completed + 1, total })}
          </span>
          {done && (
            <button onClick={close} className="min-h-touch rounded-control bg-control px-gutter text-accent">
              {t('modals.collage.close')}
            </button>
          )}
        </div>
        {done ? (
          <span className="flex items-center gap-2">
            <CheckCircle size={18} className="text-accent" aria-label={t('library.importCatalog.done')} />
            {saved} / {total}
            {saved < total && (
              <span className="text-error">{t('library.aiJobs.failed', { failedCount: total - saved })}</span>
            )}
          </span>
        ) : (
          <>
            {current && (
              <div className="flex items-center gap-2 text-accent">
                <LoaderCircle size={20} className="shrink-0 animate-spin" />
                <bdi className="truncate">{current.name}</bdi>
              </div>
            )}
            <progress
              className="w-full accent-accent"
              value={completed}
              max={total}
              aria-label={t('library.jobs.kinds.import')}
            />
          </>
        )}
      </div>
      <ol className="divide-y divide-control">
        {items.map(
          ({ index, name, status }) =>
            status !== 'copying' && (
              <li key={index} className="flex min-h-touch items-center gap-3 py-2">
                <span className="text-muted tabular-nums">{index + 1}</span>
                <bdi className="min-w-0 flex-1 break-all">{name}</bdi>
                {status === 'saved' ? (
                  <CheckCircle
                    size={20}
                    className="shrink-0 text-accent"
                    aria-label={t('library.importCatalog.done')}
                  />
                ) : (
                  <span className="flex max-w-[50%] items-center gap-2 text-error">
                    <CircleAlert size={20} className="shrink-0" />
                    {t('mobile.importFailed')}
                  </span>
                )}
              </li>
            ),
        )}
      </ol>
    </section>
  );
}
