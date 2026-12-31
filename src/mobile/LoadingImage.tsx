import PixelIslands from './PixelIslands';
import { useState, useSyncExternalStore } from 'react';
import type { LoadingAnimation } from './DisplaySettings';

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
