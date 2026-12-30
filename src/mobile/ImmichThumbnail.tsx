import { acquireThumbnail, clearThumbnailMemory, hasThumbnail, thumbnailKey } from './thumbnailQueue';
export { acquireThumbnail };
import { ImageOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cachedPlaceholder, clearPlaceholders, waitForPlaceholder } from './thumbHashes';
export { placeholder } from './thumbHashes';

window.addEventListener('irris-trim-memory', clearThumbnailMemory);
window.addEventListener('irris-trim-memory', clearPlaceholders);

export interface Photo {
  archived?: boolean | null;
  favorite?: boolean | null;
  rating?: number | null;
  checksum?: string | null;
  id: string;
  originalFileName: string;
  fileCreatedAt: string | null;
  thumbhash: string | null;
  width: number | null;
  height: number | null;
  version: string;
}

interface Props {
  defer?: boolean;
  priority?: 'visible' | 'ahead' | 'behind';
  offline?: boolean;
  person?: boolean;
  scope: string;
  photo: Pick<Photo, 'id' | 'version' | 'originalFileName'> & Partial<Pick<Photo, 'width' | 'height' | 'thumbhash'>>;
}

function Placeholder({ hash }: { hash: string }) {
  const [src, setSrc] = useState(() => cachedPlaceholder(hash));
  useEffect(() => waitForPlaceholder(hash, setSrc), [hash]);
  return src && <img className="absolute inset-0 size-full object-cover" alt="" src={src} />;
}

function ThumbnailCanvas({ scope, photo, person, priority, offline }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const { id, version, width, height, thumbhash, originalFileName } = photo;

  useEffect(() => {
    const target = canvas.current!;
    const request = acquireThumbnail({ scope, assetId: id, version, person, offline }, priority);
    let active = true;
    let generation = 0;
    async function paint() {
      const current = ++generation;
      const edge = Math.ceil(target.clientWidth * window.devicePixelRatio);
      if (!edge) return;
      try {
        const image = await request.promise;
        if (!active || generation !== current) return;
        if (!image) {
          setFailed(true);
          return;
        }
        const bitmap = await createImageBitmap(
          image,
          width && height && width >= height ? { resizeHeight: edge } : { resizeWidth: edge },
        );
        if (active && generation === current) {
          target.width = bitmap.width;
          target.height = bitmap.height;
          target.getContext('2d')?.drawImage(bitmap, 0, 0);
          setSharp(true);
          setFailed(false);
        }
        bitmap.close();
      } catch {
        if (active && generation === current) setFailed(true);
      }
    }
    const observer = new ResizeObserver(() => void paint());
    observer.observe(target);
    return () => {
      active = false;
      observer.disconnect();
      request.release?.();
    };
  }, [scope, id, version, width, height, person, priority, offline]);

  const [sharp, setSharp] = useState(() => hasThumbnail({ scope, assetId: id, version, person }));
  return (
    <>
      {!sharp && thumbhash && <Placeholder key={thumbhash} hash={thumbhash} />}
      <canvas
        ref={canvas}
        role="img"
        aria-label={originalFileName}
        className="absolute inset-0 size-full object-cover"
      />
      {failed && <ImageOff className="relative text-muted" />}
    </>
  );
}

const preloadDistance = 360;
export const thumbnailMargin = `${preloadDistance}px 0px`;

export function outsideGrid({ boundingClientRect: tile, rootBounds: root }: IntersectionObserverEntry) {
  // rootBounds includes the preload margin. Give tiles within the actual scroll area priority.
  return !!root && (tile.bottom <= root.top + preloadDistance || tile.top >= root.bottom - preloadDistance);
}

export function Thumbnail({ scope, photo, person, priority, offline, defer }: Props) {
  const tile = useRef<HTMLDivElement>(null);
  const waiting = defer && !hasThumbnail({ scope, assetId: photo.id, version: photo.version, person });
  const [inRange, setInRange] = useState(false);
  useEffect(() => {
    if (priority) return;
    const observer = new IntersectionObserver((entries) => {
      setInRange(entries[entries.length - 1].isIntersecting);
    });
    observer.observe(tile.current!);
    return () => observer.disconnect();
  }, [priority]);

  return (
    <div ref={tile} className="relative grid aspect-square place-items-center overflow-hidden bg-control">
      {waiting
        ? photo.thumbhash && <Placeholder key={photo.thumbhash} hash={photo.thumbhash} />
        : (priority || inRange) && (
            <ThumbnailCanvas
              key={thumbnailKey({ scope, assetId: photo.id, version: photo.version, person })}
              offline={offline}
              priority={priority}
              person={person}
              scope={scope}
              photo={photo}
            />
          )}
    </div>
  );
}
