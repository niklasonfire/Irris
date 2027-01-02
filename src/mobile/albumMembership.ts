import type { ActionNotice } from './ImmichActionUI';
import { invoke } from '@tauri-apps/api/core';
import type { ImmichAlbum } from '@rapidraw/utils/immichApi';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { connectionMessage, createImmichMutation, forEachPhoto } from './immichMutations';
import type { Photo } from './ImmichThumbnail';

export type Album = ImmichAlbum & { editable: boolean };

const changes = createImmichMutation({
  action: 'album',
  valid: (value): value is boolean => typeof value === 'boolean',
  request: (scope, assetId, member, albumId) =>
    invoke<boolean>('mobile_immich_membership', { scope, assetId, albumId, member }),
});

function createAlbum(scope: string, name: string) {
  return invoke<Album>('mobile_immich_create_album', { scope, name });
}

function albumsChanged(scope: string) {
  window.dispatchEvent(new CustomEvent('immich-albums-changed', { detail: { scope } }));
}

export function transferAlbums(scope: string) {
  return {
    create: async (name: string) => (await createAlbum(scope, name)).id,
    async add(id: string, assetId: string, signal: AbortSignal) {
      // A server-side duplicate or a lost response may already be a member.
      const current = await invoke<Album[]>('mobile_immich_albums', { scope, assetId, offline: false });
      signal.throwIfAborted();
      if (current.some((album) => album.id === id)) return;
      // The transfer already owns this retry. A second metadata queue could
      // apply an old destination after a waiver or a replacement.
      const added = await invoke<boolean>('mobile_immich_membership', { scope, assetId, albumId: id, member: true });
      if (!added) throw 'forbidden';
    },
    refresh: () => albumsChanged(scope),
  };
}

export function useAlbumRevision(scope?: string) {
  const synced = changes.useRevision(scope ?? '');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!scope) return;
    function changed(event: Event) {
      if ((event as CustomEvent).detail.scope === scope) refresh((n) => n + 1);
    }
    window.addEventListener('immich-albums-changed', changed);
    return () => window.removeEventListener('immich-albums-changed', changed);
  }, [scope]);
  return revision + synced;
}

function albumError(reason: unknown) {
  return (
    connectionMessage(reason) ??
    (reason === 'storage' ? ('mobile.album.storage' as const) : ('mobile.album.failed' as const))
  );
}

interface Membership {
  byPhoto: Map<string, Map<string, Album>>;
  albums?: Album[];
  pending: boolean;
  rejected?: Notice;
}

interface Notice extends ActionNotice {
  pending?: boolean;
}

export function useAlbumMembership(scope: string, photos: Photo[], offline: boolean, picker: boolean, active: boolean) {
  const { t } = useTranslation();
  const [data, setData] = useState<Membership>();
  const [error, setError] = useState<ReturnType<typeof albumError>>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [attempt, retry] = useState(0);
  const revision = useAlbumRevision(scope);

  useEffect(() => {
    let current = true;
    setError(undefined);
    setData(undefined);
    if (!active && !picker) return;
    async function read() {
      const byPhoto = new Map<string, Map<string, Album>>();
      // Opening the viewer can cache a photo's memberships before the user
      // ever visits Albums. Offline, those rows are still safe to change.
      const options = new Map<string, Album>();
      if (picker) {
        try {
          const albums = await invoke<Album[]>('mobile_immich_albums', { scope, offline });
          for (const album of albums) options.set(album.id, album);
        } catch (reason) {
          if (!offline || reason !== 'offline') throw reason;
        }
      }
      let pending = false;
      let rejected: Notice | undefined;
      let catalog: Promise<Album[]> | undefined;
      await forEachPhoto(photos, async (photo) => {
        const assetId = photo.id;
        if (!current) return;
        const items = await invoke<Album[]>('mobile_immich_albums', { scope, assetId, offline });
        const members = new Map(items.map((item) => [item.id, item]));
        if (offline) for (const album of items) if (!options.has(album.id)) options.set(album.id, album);
        const queued = await changes.pending(scope, assetId);
        if (queued.pending.size || queued.errors.size) {
          if (queued.pending.size) pending = true;
          if (!picker && [...queued.pending.keys(), ...queued.errors.keys()].some((id) => !members.has(id))) {
            catalog ??= invoke<Album[]>('mobile_immich_albums', { scope, offline: true });
            for (const album of await catalog) options.set(album.id, album);
          }
          for (const [albumId, desired] of queued.pending) {
            const album = options.get(albumId) ?? members.get(albumId);
            if (desired && album) members.set(albumId, album);
            else members.delete(albumId);
          }
          for (const [albumId, reason] of queued.errors) {
            const name = (options.get(albumId) ?? members.get(albumId))?.albumName ?? t('immich.export.album');
            rejected ??= { message: name + ' · ' + t(albumError(reason)), error: true, failed: [] };
            rejected.failed!.push(photo);
          }
        }
        byPhoto.set(assetId, members);
      });
      if (current) setData({ byPhoto, albums: picker ? [...options.values()] : undefined, pending, rejected });
    }
    void read().catch((reason) => {
      if (current) setError(albumError(reason));
    });
    return () => {
      current = false;
    };
  }, [scope, photos, offline, active, picker, revision, attempt, t]);

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(undefined), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function members(album: Album) {
    return photos.filter(({ id }) => data?.byPhoto.get(id)?.has(album.id));
  }

  async function assign(target: Album | string, member: boolean, targets: Photo[], prior: Photo[] = []) {
    if (busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      const album = typeof target === 'string' ? await createAlbum(scope, target) : target;
      const changed = [...prior];
      const failed: Photo[] = [];
      let failure: unknown;
      let pending = false;
      await forEachPhoto(targets, async (photo) => {
        try {
          const result = await changes.write(scope, photo.id, member, offline, {
            target: album.id,
            knownValue: !member,
          });
          if (result.pending) pending = true;
          changed.push(photo);
        } catch (reason) {
          failure = reason;
          failed.push(photo);
        }
      });
      albumsChanged(scope);
      const name = album.albumName;
      const message = failed.length
        ? name + ' · ' + t(albumError(failure))
        : pending
          ? name + ' · ' + t('mobile.sync.pending')
          : t(member ? 'mobile.album.added' : 'mobile.album.removed', { name });
      setNotice({
        message,
        pending,
        error: !!failed.length,
        failed,
        retry: failed.length ? () => assign(album, member, failed, changed) : undefined,
        undo: changed.length ? () => assign(album, !member, changed) : undefined,
      });
    } catch (reason) {
      setNotice({ message: t('immich.export.newAlbumFailed', { error: t(albumError(reason)) }), error: true });
    } finally {
      setBusy(false);
    }
  }

  const first = photos.length ? data?.byPhoto.get(photos[0].id) : undefined;
  const recent = notice?.pending && data && !data.pending ? undefined : notice;
  return {
    notice: recent ?? data?.rejected ?? (data?.pending ? { message: t('mobile.sync.pending') } : undefined),
    busy,
    context:
      first && (Array.from(first.values(), ({ albumName }) => albumName).join(' · ') || t('immich.export.noAlbum')),
    albums: data?.albums,
    error,
    retry: () => retry((n) => n + 1),
    create: (name: string) => assign(name, true, photos),
    current(albumId?: string) {
      const album = albumId && first?.get(albumId);
      if (!album || !album.editable || members(album).length !== photos.length) return;
      return { album, remove: () => assign(album, false, photos) };
    },
    row(album: Album) {
      const included = members(album);
      const all = included.length === photos.length;
      return {
        pressed: !all && included.length > 0 ? ('mixed' as const) : all,
        toggle: () =>
          assign(album, !all, all ? photos : photos.filter(({ id }) => !data?.byPhoto.get(id)?.has(album.id))),
      };
    },
  };
}
