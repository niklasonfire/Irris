import { useAlbumRevision } from './albumMembership';
import { collectionPages, type PhotoCollection } from './collectionPages';
import { useEffect, useState } from 'react';
import { useArchive } from './ImmichArchive';
import { connectionError, type ConnectionError, type Timeline } from './ImmichLibrary';
import type { Photo } from './ImmichThumbnail';
import { queuedFavorites, useFavoriteRevision } from './immichFavorites';

// A complete snapshot backs both the badge and Select All. Only the shared
// gallery viewport mounts thumbnails, even for collections spanning many pages.
export function usePhotoCollection(timeline: Timeline | undefined, active: boolean, collection: PhotoCollection) {
  const { scope, offline } = timeline ?? {};
  const { visible } = useArchive();
  const [photos, setPhotos] = useState<Photo[]>();
  const [error, setError] = useState<ConnectionError>();
  const [revision, setRevision] = useState(0);
  const albumRevision = useAlbumRevision(collection === 'offline' ? scope : undefined);
  const favoriteRevision = useFavoriteRevision(collection === 'favorites' ? (scope ?? '') : '');
  function refresh() {
    setRevision((value) => value + 1);
  }

  useEffect(() => {
    if (!scope || !active) return;
    let current = true;
    async function read(scope: string) {
      const items = new Map<string, Photo>();
      for await (const batch of collectionPages(scope, collection, offline)) {
        if (!current) return;
        for (const photo of batch) items.set(photo.id, photo);
      }
      if (collection === 'favorites') {
        for (const { assetId, photo, value } of await queuedFavorites(scope)) {
          if (!value) items.delete(assetId);
          else if (photo) items.set(assetId, { ...photo, favorite: true });
        }
      }
      if (!current) return;
      setPhotos([...items.values()].sort((a, b) => (b.fileCreatedAt ?? '').localeCompare(a.fileCreatedAt ?? '')));
      setError(undefined);
    }
    void read(scope).catch((reason) => {
      if (!current) return;
      setError(connectionError(reason));
      if (reason === 'offline' && !offline) window.dispatchEvent(new CustomEvent('immich-offline', { detail: scope }));
    });
    const changed = collection === 'favorites' ? 'immich-favorites-changed' : 'immich-pins-changed';
    window.addEventListener(changed, refresh);
    window.addEventListener('immich-moved', refresh);
    return () => {
      current = false;
      window.removeEventListener(changed, refresh);
      window.removeEventListener('immich-moved', refresh);
    };
  }, [scope, active, offline, collection, revision, favoriteRevision, albumRevision]);
  return { photos: photos && visible(photos, 'results'), error, refresh };
}
