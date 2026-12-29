import { invoke } from '@tauri-apps/api/core';
import { ImageOff } from 'lucide-react';
import { type RefObject, startTransition, useEffect, useRef, useState } from 'react';
import { thumbHashToDataURL } from 'thumbhash';

export interface Photo {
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
  grid?: RefObject<HTMLDivElement | null>;
  person?: boolean;
  scope: string;
  photo: Pick<Photo, 'id' | 'version' | 'originalFileName'> & Partial<Pick<Photo, 'width' | 'height' | 'thumbhash'>>;
}

const previews = new Map<string, Blob>();
const thumbnails = new Map<string, Blob>();
const pending = new Map<string, { requestId: string; promise: Promise<Blob | null>; users: number }>();

interface ThumbnailRequest {
  scope: string;
  assetId: string;
  version: string;
  preview?: boolean;
  person?: boolean;
}

function thumbnailKey({ scope, assetId, version, preview = false, person = false }: ThumbnailRequest) {
  return JSON.stringify([scope, assetId, version, preview, person]);
}

export function acquireThumbnail(options: ThumbnailRequest) {
  const key = thumbnailKey(options);
  const { preview = false, person = false } = options;
  const cache = preview ? previews : thumbnails;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return { promise: Promise.resolve(hit) };
  }
  let request = pending.get(key);
  if (!request) {
    const requestId = crypto.randomUUID();
    const promise = invoke<ArrayBuffer>('mobile_immich_thumbnail', {
      ...options,
      requestId,
      preview,
      person,
    })
      .then((bytes) => {
        const image = new Blob([bytes]);
        if (pending.get(key)?.requestId === requestId) {
          cache.set(key, image);
          if (cache.size > (preview ? 3 : 96)) cache.delete(cache.keys().next().value!);
        }
        return image;
      })
      .catch(() => null)
      .finally(() => {
        if (pending.get(key)?.requestId === requestId) pending.delete(key);
      });
    request = { promise, requestId, users: 0 };
    pending.set(key, request);
  }
  const current = request;
  current.users++;
  return {
    promise: current.promise,
    release() {
      current.users--;
      queueMicrotask(() => {
        if (!current.users && pending.get(key) === current) {
          pending.delete(key);
          void invoke('mobile_immich_cancel', { requestId: current.requestId });
        }
      });
    },
  };
}

export function placeholder(hash: string | null) {
  if (!hash) return;
  try {
    const bytes = Uint8Array.from(atob(hash), (char) => char.charCodeAt(0));
    if (bytes.length >= 5) return thumbHashToDataURL(bytes);
  } catch {
    return;
  }
}

function ThumbnailCanvas({ scope, photo, person }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const { id, version, width, height, thumbhash, originalFileName } = photo;

  useEffect(() => {
    const target = canvas.current!;
    const request = acquireThumbnail({ scope, assetId: id, version, person });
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
          setSrc(undefined);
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
  }, [scope, id, version, width, height, person]);

  const [src, setSrc] = useState(() =>
    thumbnails.has(thumbnailKey({ scope, assetId: id, version, person })) ? undefined : placeholder(thumbhash ?? null),
  );
  return (
    <>
      {src && <img className="absolute inset-0 size-full object-cover" alt="" src={src} />}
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

export function Thumbnail({ scope, photo, person, grid }: Props) {
  const tile = useRef<HTMLDivElement>(null);
  const [inRange, setInRange] = useState(false);
  useEffect(() => {
    // The gallery clips its children, so expanding the window's margin would still stop at the grid edge.
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry.intersectionRatio) setInRange(false);
        else if (grid && outsideGrid(entry)) startTransition(() => setInRange(true));
        else setInRange(true);
      },
      { root: grid?.current, rootMargin: grid ? thumbnailMargin : '0px', threshold: 0.001 },
    );
    observer.observe(tile.current!);
    return () => observer.disconnect();
  }, [grid]);

  return (
    <div ref={tile} className="relative grid aspect-square place-items-center overflow-hidden bg-control">
      {inRange && (
        <ThumbnailCanvas
          key={thumbnailKey({ scope, assetId: photo.id, version: photo.version, person })}
          person={person}
          scope={scope}
          photo={photo}
        />
      )}
    </div>
  );
}
