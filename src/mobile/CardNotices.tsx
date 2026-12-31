import { useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MobileNavigation } from './MobileNavigation';
import { SdCard, useTransfers } from './OriginalUploads';
import { sourceFiles, sourcePairs, type SourceFile } from './uploadSource';

export function CardNotices({ active, compact }: { active: boolean; compact?: boolean }) {
  const { t } = useTranslation();
  const { openPage } = useContext(MobileNavigation)!;
  const cards = useTransfers().uploads?.cards;
  const [counts, setCounts] = useState<Map<string, number>>();
  useEffect(() => {
    if (!active || !cards?.length) return;
    let cancelled = false;
    async function count() {
      const next = new Map<string, number>();
      for (const { sources } of cards!) {
        const source = sources[0];
        if (!source) continue;
        // Count shots with the same provider pages and RAW/JPEG pairing as
        // Foto Upload, without opening originals or making requests to Immich.
        const files: SourceFile[] = [];
        try {
          for await (const batch of sourceFiles(source)) {
            if (cancelled) return;
            files.push(...batch);
          }
          next.set(source.tree, sourcePairs(files).length);
        } catch {
          if (cancelled) return;
        }
      }
      setCounts(next);
    }
    const start = window.setTimeout(() => void count(), 0);
    return () => {
      cancelled = true;
      window.clearTimeout(start);
      setCounts(undefined);
    };
  }, [active, cards]);

  return cards?.map((card) => {
    const source = card.sources[0];
    const number = source && counts?.get(source.tree);
    return (
      <button
        key={card.volume}
        className={`mx-gutter flex w-[calc(100%-2*var(--spacing-gutter))] items-center gap-3 rounded-[8px] bg-[#252525] leading-[1.4] px-3 text-start [overflow-wrap:anywhere] active:bg-[#323232] max-[355px]:gap-2 ${compact ? 'mt-2 mb-2.5 min-h-[52px] py-[7px]' : 'mt-3.5 min-h-[60px] py-2.5'}`}
        onClick={() => openPage('upload', card)}
      >
        <SdCard size={21} className="shrink-0" />
        <span className="min-w-0 flex-1 text-[0.9rem] font-[550]">
          {t('mobile.removable.detected')}
          {number !== undefined && (
            <small className="mt-0.5 block text-[0.78rem] font-normal text-muted max-[355px]:text-[0.73rem]">
              <bdi>{source.name}</bdi> ·{' '}
              {t(number === 1 ? 'mobile.removable.shot' : 'mobile.removable.shots', { number })}
            </small>
          )}
        </span>
        <span className="max-w-[40%] text-[0.8rem] font-semibold text-marker">{t('mobile.menu.upload')}</span>
      </button>
    );
  });
}
