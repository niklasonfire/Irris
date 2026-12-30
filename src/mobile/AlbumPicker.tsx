import { invoke } from '@tauri-apps/api/core';
import type { ImmichAlbum } from '@rapidraw/utils/immichApi';
import { Check, Images, LoaderCircle, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Thumbnail } from './ImmichThumbnail';

type Album = ImmichAlbum & { editable: boolean };

function albumError(reason: unknown) {
  switch (reason) {
    case 'forbidden':
    case 'unauthorized':
      return `mobile.connection.${reason}` as const;
    case 'offline':
      return 'mobile.disconnected' as const;
    case 'storage':
      return 'mobile.album.storage' as const;
    default:
      return 'mobile.album.failed' as const;
  }
}

function useAlbums(scope: string, offline: boolean, assetId?: string) {
  const [albums, setAlbums] = useState<Album[]>();
  const [error, setError] = useState<ReturnType<typeof albumError>>();
  const [revision, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setError(undefined);
    setAlbums(undefined);
    void invoke<Album[]>('mobile_immich_albums', { scope, assetId, offline })
      .then((items) => {
        if (current) setAlbums(items);
      })
      .catch((reason) => {
        if (current) setError(albumError(reason));
      });
    return () => {
      current = false;
    };
  }, [scope, assetId, offline, revision]);
  return { albums, error, retry: () => retry((n) => n + 1) };
}

export function usePhotoAlbums(scope: string, assetId: string, offline: boolean) {
  const { t } = useTranslation();
  const membership = useAlbums(scope, offline, assetId);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
  async function change(target: Album | string, member: boolean) {
    if (busy) return;
    setBusy(true);
    let album = typeof target === 'string' ? undefined : target;
    try {
      album ??= await invoke<Album>('mobile_immich_create_album', { scope, name: target });
      const result = await invoke<boolean>('mobile_immich_membership', { scope, assetId, albumId: album.id, member });
      if (result !== member) throw 'changed';
      setNotice({ message: t(member ? 'mobile.album.added' : 'mobile.album.removed', { name: album.albumName }) });
      membership.retry();
    } catch (reason) {
      const error = t(albumError(reason));
      setNotice({
        message: album ? album.albumName + ' · ' + error : t('immich.export.newAlbumFailed', { error }),
        error: true,
      });
    } finally {
      setBusy(false);
    }
  }
  const names = membership.albums?.map((item) => item.albumName).join(' · ');
  return {
    ...membership,
    notice,
    busy,
    change,
    context: names === '' ? t('immich.export.noAlbum') : names,
  };
}

export function AlbumPicker({
  scope,
  offline,
  membership,
  close,
}: {
  close: () => void;
  scope: string;
  offline: boolean;
  membership: ReturnType<typeof usePhotoAlbums>;
}) {
  const { t } = useTranslation();
  const list = useAlbums(scope, offline);
  const error = membership.error ? membership : list;
  if (error.error)
    return (
      <button className="min-h-touch text-start" onClick={error.retry}>
        {t(error.error)} · {t('ui.errors.retry')}
      </button>
    );
  if (!list.albums || !membership.albums)
    return <LoaderCircle aria-label={t('immich.settings.working')} className="animate-spin" />;
  return (
    <>
      {list.albums.map((album) => {
        const all = membership.albums!.some(({ id }) => id === album.id);
        const Icon = all ? Check : Plus;
        return (
          <button
            key={album.id}
            disabled={!album.editable || membership.busy}
            onClick={() => {
              close();
              void membership.change(album, !all);
            }}
            aria-pressed={all}
            className="flex min-h-touch w-full items-center gap-3 py-2 text-start aria-pressed:text-marker"
          >
            <span aria-hidden className="size-10 shrink-0 overflow-hidden rounded-md">
              {album.albumThumbnailAssetId ? (
                <Thumbnail
                  scope={scope}
                  offline={offline}
                  photo={{ id: album.albumThumbnailAssetId, version: '', originalFileName: album.albumName }}
                />
              ) : (
                <Images className="m-auto h-full text-muted" />
              )}
            </span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{album.albumName}</span>
            <Icon aria-hidden size={20} className="shrink-0" />
          </button>
        );
      })}
      <form
        className="mt-3 flex shrink-0 items-center rounded-control border border-line"
        onSubmit={(event) => {
          event.preventDefault();
          const name = String(new FormData(event.currentTarget).get('name')).trim();
          if (!name || offline || membership.busy) return;
          close();
          void membership.change(name, true);
        }}
      >
        <input
          required
          name="name"
          disabled={offline || membership.busy}
          className="min-h-touch min-w-0 flex-1 bg-transparent px-3"
          placeholder={t('immich.export.newAlbum')}
          aria-label={t('immich.export.newAlbumName')}
        />
        <button className="icon-button" disabled={offline || membership.busy} aria-label={t('mobile.album.create')}>
          <Plus size={20} />
        </button>
      </form>
    </>
  );
}
