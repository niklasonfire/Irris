import { Album, Check, Ellipsis, Images, LoaderCircle, Lock, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionFeedback, ActionMenu } from './ImmichActionUI';
import { Thumbnail, type Photo } from './ImmichThumbnail';
import { useAlbumMembership } from './albumMembership';

export function useAlbumActions(
  scope: string,
  photos: Photo[],
  offline: boolean,
  selection: boolean,
  albumId?: string,
) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const membership = useAlbumMembership(scope, photos, offline, open, !selection || !!albumId);
  const current = membership.current(albumId);
  const close = () => setOpen(false);
  return {
    picker: {
      icon: Album,
      label: t('immich.export.album'),
      busy: membership.busy,
      expanded: open,
      run: () => setOpen(true),
    },
    remove: current && {
      icon: Album,
      label: t('mobile.album.remove', { name: current.album.albumName }),
      disabled: membership.busy,
      run: current.remove,
    },
    context: !selection && membership.context,
    feedback: membership.notice && <ActionFeedback selection={selection} {...membership.notice} />,
    dialog: open && (
      <ActionMenu
        title={t('mobile.album.select')}
        name={selection ? t('mobile.selection.count', { number: photos.length }) : photos[0].originalFileName}
        close={close}
      >
        <AlbumPicker close={close} scope={scope} offline={offline} membership={membership} />
      </ActionMenu>
    ),
  };
}

function AlbumPicker({
  scope,
  offline,
  membership,
  close,
}: {
  close: () => void;
  scope: string;
  offline: boolean;
  membership: ReturnType<typeof useAlbumMembership>;
}) {
  const { t } = useTranslation();
  const { albums, error, retry } = membership;
  if (error)
    return (
      <button className="min-h-touch text-start" onClick={retry}>
        {t(error)} · {t('ui.errors.retry')}
      </button>
    );
  if (!albums) return <LoaderCircle aria-label={t('immich.settings.working')} className="animate-spin" />;
  return (
    <>
      {albums.map((album) => {
        const { pressed, toggle } = membership.row(album);
        const Icon = pressed === 'mixed' ? Ellipsis : pressed ? Check : Plus;
        return (
          <button
            key={album.id}
            disabled={!album.editable || membership.busy}
            onClick={() => {
              close();
              void toggle();
            }}
            aria-pressed={pressed}
            className="flex min-h-touch w-full items-center gap-3 py-2 text-start enabled:aria-pressed:text-marker"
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
            {!album.editable && <Lock aria-hidden size={16} className="shrink-0 text-muted" />}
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
          void membership.create(name);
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
