import { Album, Check, ChevronRight, Ellipsis, Images, LoaderCircle, Lock, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionFeedback, ActionMenu } from './ImmichActionUI';
import { Thumbnail, type Photo } from './ImmichThumbnail';
import type { AlbumTarget } from './uploadQueue';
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
    feedback: membership.notice && <ActionFeedback {...membership.notice} />,
    dialog:
      open &&
      (selection ? (
        <AlbumPicker scope={scope} offline={offline} membership={membership} close={close} />
      ) : (
        <ActionMenu title={t('mobile.album.select')} name={photos[0].originalFileName} close={close}>
          <AlbumRows close={close} scope={scope} offline={offline} membership={membership} />
        </ActionMenu>
      )),
  };
}

type Picker = {
  close: () => void;
  scope: string;
  offline: boolean;
  target?: AlbumTarget;
  choose?: (album: AlbumTarget) => void;
  clear?: () => void;
  existingOnly?: boolean;
};

const empty: Photo[] = [];

export function AlbumTargetPicker(props: Picker & { choose: (album: AlbumTarget) => void }) {
  const membership = useAlbumMembership(props.scope, empty, props.offline, true, false);
  return <AlbumPicker {...props} membership={membership} />;
}

type PickerProps = Picker & { membership: ReturnType<typeof useAlbumMembership> };

function AlbumPicker(props: PickerProps) {
  const { t } = useTranslation();
  const { clear, choose, close, membership, offline } = props;
  const [creating, setCreating] = useState(false);
  return (
    <ActionMenu
      remote={false}
      title={t(creating ? 'mobile.albumTarget.new' : 'mobile.uploadSource.album')}
      close={close}
    >
      {creating ? (
        <form
          className="mt-3 flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get('name')).trim();
            if (!name || membership.busy) return;
            close();
            if (choose) choose({ name });
            else void membership.create(name);
          }}
        >
          <input
            required
            maxLength={50}
            name="name"
            className="min-h-touch min-w-0 rounded-control border border-line bg-control px-3"
            placeholder={t('immich.export.newAlbumName')}
            aria-label={t('immich.export.newAlbumName')}
          />
          <button className="primary-button bg-marker font-semibold text-canvas">
            {t(clear ? 'mobile.albumTarget.choose' : 'mobile.uploadSource.next')}
          </button>
        </form>
      ) : (
        <>
          {clear && (
            <button className="flex min-h-16 w-full shrink-0 items-center gap-3 py-3 text-start" onClick={clear}>
              <Images className="shrink-0" size={23} />
              <span className="flex-1">
                {t('mobile.albumTarget.none')}
                <small className="mt-1 block text-sm text-muted">{t('mobile.albumTarget.photos')}</small>
              </span>
              <ChevronRight className="shrink-0 text-muted rtl:rotate-180" size={18} />
            </button>
          )}
          <AlbumRows {...props} selection />
          {!props.existingOnly && (
            <button
              className="mt-3 flex min-h-14 shrink-0 items-center gap-3 border-t border-line pt-2 text-start"
              disabled={membership.busy || (!choose && offline)}
              onClick={() => setCreating(true)}
            >
              <Plus className="shrink-0" size={23} />
              <span className="flex-1">{t('mobile.albumTarget.create')}</span>
              <ChevronRight className="shrink-0 text-muted rtl:rotate-180" size={18} />
            </button>
          )}
        </>
      )}
    </ActionMenu>
  );
}

function AlbumRows({
  scope,
  offline,
  membership,
  close,
  choose,
  target,
  selection,
}: PickerProps & { selection?: boolean }) {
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
        if (choose && !album.editable) return null;
        const row = membership.row(album);
        const pressed = choose ? target?.id === album.id : row.pressed;
        const Icon = pressed === 'mixed' ? Ellipsis : pressed ? Check : Plus;
        return (
          <button
            key={album.id}
            disabled={!album.editable || membership.busy}
            onClick={() => {
              close();
              if (choose) choose({ name: album.albumName, id: album.id });
              else void row.toggle();
            }}
            aria-label={album.albumName}
            aria-pressed={pressed}
            className={
              'flex min-h-touch w-full shrink-0 items-center gap-3 text-start enabled:aria-pressed:text-marker ' +
              (selection ? 'py-3' : 'py-2')
            }
          >
            <span aria-hidden className={'shrink-0 overflow-hidden rounded-md ' + (selection ? 'size-12' : 'size-10')}>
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
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {album.albumName}
              {selection && (
                <small className="mt-1 block text-sm text-muted">
                  {t('video.timelapse.photoCount', { count: album.assetCount })}
                </small>
              )}
            </span>
            {!album.editable && <Lock aria-hidden size={16} className="shrink-0 text-muted" />}
            {(!choose || pressed) && <Icon aria-hidden size={20} className="shrink-0" />}
          </button>
        );
      })}
      {!selection && (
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
      )}
    </>
  );
}
