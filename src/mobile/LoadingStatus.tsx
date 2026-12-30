import { CloudDownload, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LoadingAnimation } from './LoadingImage';

interface LoadingStatusProps {
  mode: LoadingAnimation;
  preparing: boolean;
  progress?: number | null;
}

export default function LoadingStatus({ mode, preparing, progress }: LoadingStatusProps) {
  const { t } = useTranslation();
  const percent = !preparing && typeof progress === 'number' ? progress : undefined;
  const ring = mode !== 'progress' && mode !== 'focus';
  return (
    <div role="status" className="loading-status" data-mode={mode}>
      {preparing || (ring && percent === undefined) ? (
        <LoaderCircle size={18} className="animate-spin" />
      ) : ring ? (
        <span
          className="loading-ring"
          style={{ background: `conic-gradient(var(--color-marker) ${percent}%, #717171 0)` }}
        />
      ) : (
        <CloudDownload size={18} />
      )}
      <span>{t(preparing ? 'mobile.preparingImage' : 'mobile.loadingOriginal')}</span>
      {percent !== undefined && (
        <>
          <strong className="shrink-0">{percent} %</strong>
          {!ring && (
            <span className="loading-track">
              <span className="block h-full bg-marker" style={{ width: percent + '%' }} />
            </span>
          )}
        </>
      )}
    </div>
  );
}
