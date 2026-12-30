import { setPreviewAspect } from './editorPreview';
import { ScanEye } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

const preference = 'irris.loadingAnimation';
const animations = ['progress', 'focus'] as const;

export function loadingAnimation() {
  const saved = localStorage.getItem(preference);
  return animations.find((value) => value === saved) ?? 'progress';
}

export function LoadingAnimationSettings() {
  const { t } = useTranslation();
  const [selected, setSelected] = useState(loadingAnimation);
  return (
    <section className="settings-group">
      <h2>
        <ScanEye />
        {t('mobile.loadingAnimation.title')}
      </h2>
      <div className="flex flex-wrap gap-2">
        {animations.map((animation) => (
          <button
            key={animation}
            className="mode-button"
            aria-pressed={selected === animation}
            onClick={() => {
              localStorage.setItem(preference, animation);
              setSelected(animation);
            }}
          >
            {t(`mobile.loadingAnimation.${animation}`)}
          </button>
        ))}
      </div>
    </section>
  );
}

export type LoadingAnimation = (typeof animations)[number];

interface LoadingImageProps {
  mode: LoadingAnimation;
  preview: string;
  progress?: number | null;
}

export default function LoadingImage({ mode, preview, progress }: LoadingImageProps) {
  const blur = mode === 'focus' && progress !== undefined ? 11 * (1 - (progress ?? 0) / 100) : 0;
  return (
    <img
      className="viewer-image"
      src={preview}
      alt=""
      style={blur > 0 ? { filter: `blur(${blur}px)`, clipPath: 'inset(0)' } : undefined}
      onLoad={({ currentTarget }) => setPreviewAspect(currentTarget)}
    />
  );
}
