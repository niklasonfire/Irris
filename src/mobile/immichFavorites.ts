import { useEffect, useState } from 'react';
import type { Photo } from './ImmichThumbnail';
import { invoke } from '@tauri-apps/api/core';
import { createImmichMutation, type MutationState } from './immichMutations';

export type Favorite = MutationState<boolean>;
export const {
  read: readFavorite,
  write: writeFavorite,
  useRevision: useFavoriteRevision,
  queuedPhotos: queuedFavorites,
} = createImmichMutation<boolean>({
  action: 'favorite',
  replayed: ({ scope, photo }, error) => {
    if (photo && error) window.dispatchEvent(new CustomEvent('immich-favorite-rejected', { detail: { scope, photo } }));
  },
  valid: (value): value is boolean => typeof value === 'boolean',
  request: (scope, assetId, favorite, _target, previous, checksum) =>
    invoke<boolean>('mobile_immich_favorite', { scope, assetId, favorite, previous, checksum }),
});

// A rejected replay can refer to a photo that has already disappeared from Immich.
export function useFavoriteRejections(scope?: string) {
  const [failed, setFailed] = useState<Photo[]>([]);
  useEffect(() => {
    if (!scope) return;
    let timer: number | undefined;
    function rejected(event: Event) {
      const detail = (event as CustomEvent<{ scope: string; photo: Photo }>).detail;
      if (detail.scope !== scope) return;
      setFailed((current) => [...current, detail.photo]);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setFailed([]), 8000);
    }
    window.addEventListener('immich-favorite-rejected', rejected);
    return () => {
      window.removeEventListener('immich-favorite-rejected', rejected);
      window.clearTimeout(timer);
    };
  }, [scope]);
  return failed;
}
