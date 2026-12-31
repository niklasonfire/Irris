import { useAlbumRevision } from './albumMembership';
import { ImmichLibrary, LibraryHeader, connectionError, type ConnectionError, type Timeline } from './ImmichLibrary';
import { OfflineAlbum, type AlbumStatus } from './OfflineAlbum';
import { Thumbnail } from './ImmichThumbnail';
import type { ImmichAlbum } from '@rapidraw/utils/immichApi';
import type { AlbumEntry } from './Library';
import { CloudAlert, CloudCheck, LoaderCircle } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';

interface Props {
  timeline?: Timeline;
  active: boolean;
  album?: ImmichAlbum;
  onSelect: (album: ImmichAlbum) => void;
  back: () => void;
}

export function useImmichAlbums({ timeline, active, album, onSelect, back }: Props) {
  const albumId = album?.id;
  const { t } = useTranslation();
  const scope = timeline?.scope ?? '';
  const offline = !!timeline?.offline;
  const albumRevision = useAlbumRevision(scope);
  const [remote, setRemote] = useState<ImmichAlbum[]>();
  const [saved, setSaved] = useState<Map<string, AlbumStatus>>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((value) => value + 1);
  const albums = (remote ?? []).filter((album) => !offline || album.id === albumId);
  const known = new Set(albums.map((album) => album.id));
  for (const { album } of saved?.values() ?? []) {
    if (!known.has(album.id)) albums.push(album);
  }
  const selected = albums.find((album) => album.id === albumId) ?? album;
  const [error, setError] = useState<ConnectionError | 'mobile.album.storage'>();

  useEffect(() => {
    if (!scope) return;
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
  }, [scope, revision, timeline, albumRevision]);
  useEffect(() => {
    if (!scope || !active || offline || error) return;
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
  }, [scope, active, offline, revision, error, albumRevision]);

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
  const loading = !saved || (!offline && !remote && !albums.length);
  const notice =
    retry ||
    (loading ? (
      <LoaderCircle aria-label={t('immich.settings.working')} className="mx-auto my-6 animate-spin text-accent" />
    ) : (
      !albums.length && (
        <p className="px-gutter text-muted">{t(offline ? 'immich.sync.offline' : 'library.folders.noAlbums')}</p>
      )
    ));

  const entries = albums.map((album): AlbumEntry => {
    const status = saved?.get(album.id);
    const cover = status
      ? status.cover
      : album.albumThumbnailAssetId && {
          id: album.albumThumbnailAssetId,
          version: '',
          originalFileName: album.albumName,
        };
    return {
      id: album.id,
      title: album.albumName,
      count: album.assetCount,
      cover: cover && <Thumbnail scope={scope} photo={cover} offline={offline} />,
      status: status && (
        <span className="flex items-center gap-1">
          {status.pending.length || status.missing.length ? (
            <CloudAlert size={16} className="text-accent" />
          ) : (
            <CloudCheck size={16} />
          )}
          {status.album.assetCount - status.pending.length} / {status.album.assetCount}
        </span>
      ),
      open: () => onSelect(album),
    };
  });

  const detail = selected && timeline && (
    <ImmichLibrary
      key={selected.id}
      timeline={timeline}
      albumId={selected.id}
      header={
        <>
          <LibraryHeader title={selected.albumName} onBack={back} />
          <OfflineAlbum
            scope={scope}
            album={selected}
            saved={saved?.get(selected.id)}
            offline={offline}
            refresh={refresh}
          />
        </>
      }
    />
  );
  return { entries, notice, detail };
}
