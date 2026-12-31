import PixelIslands from './PixelIslands';
import { ScanEye } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

const preference = 'irris.loadingAnimation';
const animations = ['progress', 'focus', 'islands'] as const;

export function loadingAnimation() {
  const saved = localStorage.getItem(preference);
  return animations.find((value) => value === saved) ?? 'islands';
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
      <div className="flex flex-wrap gap-2" role="group" aria-label={t('mobile.loadingAnimation.title')}>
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
      <p className="text-sm text-muted" aria-live="polite">
        {t(`mobile.loadingAnimation.hint.${selected}`)}
      </p>
    </section>
  );
}

export type LoadingAnimation = (typeof animations)[number];

interface LoadingImageProps {
  mode: LoadingAnimation;
  preview: string;
  progress?: number | null;
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function subscribeMotion(listener: () => void) {
  reducedMotion.addEventListener('change', listener);
  return () => reducedMotion.removeEventListener('change', listener);
}

export default function LoadingImage({ mode, preview, progress }: LoadingImageProps) {
  const [image, setImage] = useState<HTMLImageElement>();
  const reduced = useSyncExternalStore(subscribeMotion, () => reducedMotion.matches);
  const animate = !reduced && progress !== undefined && progress !== 100;
  const blur = animate && mode === 'focus' ? (11 / 960) * (1 - (progress ?? 0) / 100) : 0;
  return (
    <>
      <img
        key={preview}
        className="viewer-image"
        src={preview}
        alt=""
        style={blur > 0 ? { filter: `blur(calc(var(--fit-width) * ${blur}))`, clipPath: 'inset(0)' } : undefined}
        onLoad={({ currentTarget }) => {
          const aspect = currentTarget.naturalWidth / currentTarget.naturalHeight;
          currentTarget.parentElement!.style.setProperty('--photo-aspect', String(aspect));
          setImage(currentTarget);
        }}
      />
      {animate && mode === 'islands' && image?.getAttribute('src') === preview && (
        <PixelIslands image={image} progress={progress} />
      )}
    </>
  );
}
