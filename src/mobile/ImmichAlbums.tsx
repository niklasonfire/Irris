import { ImmichLibrary, connectionError, type ConnectionError, type Timeline } from './ImmichLibrary';
import { OfflineAlbum, type AlbumStatus } from './OfflineAlbum';
import { Thumbnail } from './ImmichThumbnail';
import type { ImmichAlbum } from '@rapidraw/utils/immichApi';
import { ArrowLeft, CloudAlert, CloudCheck, Images, LoaderCircle } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';

interface Props {
  timeline: Timeline;
  active: boolean;
  albumId?: string;
  onSelect: (id?: string) => void;
}

export default function ImmichAlbums({ timeline, active, albumId, onSelect }: Props) {
  const { t } = useTranslation();
  const { scope, offline } = timeline;
  const [remote, setRemote] = useState<ImmichAlbum[]>();
  const [saved, setSaved] = useState<Map<string, AlbumStatus>>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  const albums = (remote ?? []).filter((album) => !offline || album.id === albumId);
  const known = new Set(albums.map((album) => album.id));
  for (const { album } of saved?.values() ?? []) {
    if (!known.has(album.id)) albums.push(album);
  }
  const selected = albums.find((album) => album.id === albumId);
  const [error, setError] = useState<ConnectionError | 'mobile.album.storage'>();

  useEffect(() => {
    let current = true;
    void invoke<AlbumStatus[]>('mobile_immich_offline_albums', { scope })
      .then((result) => {
        if (current) setSaved(new Map(result.map((item) => [item.album.id, item])));
      })
      .catch(() => {
        if (current) setError('mobile.album.storage');
      });
    return () => {
      current = false;
    };
  }, [scope, revision, timeline]);
  useEffect(() => {
    if (!active || offline || remote || error) return;
    let current = true;
    void invoke<ImmichAlbum[]>('mobile_immich_albums', { scope })
      .then((result) => {
        if (current) setRemote(result);
      })
      .catch((reason) => {
        if (!current) return;
        if (reason === 'offline') window.dispatchEvent(new CustomEvent('immich-offline', { detail: scope }));
        else setError(connectionError(reason));
      });
    return () => {
      current = false;
    };
  }, [scope, active, offline, remote, error]);

  const retry = error && (
    <button
      className="min-h-touch px-4 text-accent"
      onClick={() => {
        setError(undefined);
        refresh();
      }}
    >
      {t(error)} · {t('ui.errors.retry')}
    </button>
  );
  if (error && (!saved || !albums.length)) return retry;
  if (!saved || (!offline && !remote && !albums.length))
    return (
      <LoaderCircle aria-label={t('immich.settings.working')} className="mx-auto mt-12 animate-spin text-accent" />
    );
  if (!albums.length)
    return <p className="p-5 text-muted">{t(offline ? 'immich.sync.offline' : 'library.folders.noAlbums')}</p>;

  return (
    <>
      <div hidden={!!selected} className="h-full overflow-y-auto">
        {retry}
        <div className="grid grid-cols-2 gap-4 p-4 landscape:grid-cols-4">
          {albums.map((album) => {
            const status = saved.get(album.id);
            const cover = status?.cover;
            return (
              <button
                key={album.id}
                onClick={() => onSelect(album.id)}
                aria-label={album.albumName}
                className="min-w-0 text-start"
              >
                <div className="overflow-hidden rounded-control">
                  {cover ? (
                    <Thumbnail scope={scope} photo={cover} offline={offline} />
                  ) : album.albumThumbnailAssetId ? (
                    <Thumbnail
                      scope={scope}
                      offline={offline}
                      photo={{ id: album.albumThumbnailAssetId, version: '', originalFileName: album.albumName }}
                    />
                  ) : (
                    <div className="grid aspect-square place-items-center bg-control text-muted">
                      <Images />
                    </div>
                  )}
                </div>
                <span className="mt-2 block truncate font-medium">{album.albumName}</span>
                <span className="block text-sm text-muted">
                  {status ? (
                    <span className="flex items-center gap-1">
                      {status.pending.length || status.missing.length ? (
                        <CloudAlert size={16} className="text-accent" />
                      ) : (
                        <CloudCheck size={16} />
                      )}
                      {status.album.assetCount - status.pending.length} / {status.album.assetCount}
                    </span>
                  ) : (
                    album.assetCount
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {selected && (
        <div className="flex h-full flex-col">
          <div className="flex items-center gap-2 px-2">
            <button
              className="grid size-12 shrink-0 place-items-center"
              aria-label={t('video.nesting.back')}
              onClick={() => onSelect()}
            >
              <ArrowLeft className="rtl:rotate-180" />
            </button>
            <h2 className="truncate text-lg font-medium">{selected.albumName}</h2>
          </div>
          <OfflineAlbum
            key={selected.id}
            scope={scope}
            album={selected}
            saved={saved.get(selected.id)}
            offline={offline}
            refresh={refresh}
          />
          <div className="min-h-0 flex-1">
            <ImmichLibrary key={selected.id} timeline={timeline} albumId={selected.id} />
          </div>
        </div>
      )}
    </>
  );
}
