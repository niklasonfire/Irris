import type { ImmichAlbum } from '@rapidraw/utils/immichApi';
import {
  Archive,
  ChevronRight,
  Cloud,
  CloudDownload,
  Heart,
  History,
  Images,
  LoaderCircle,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MobileNavigation } from './MobileNavigation';
import { CardNotices } from './CardNotices';
import { useImmichAlbums } from './ImmichAlbums';
import { useCollectionCount, type Collection } from './ImmichArchive';
import { ImmichLibrary, LibraryHeader, type Timeline } from './ImmichLibrary';
import type { PhotoCollection } from './collectionPages';
import { usePhotoCollection } from './usePhotoCollection';

export type LibraryPage =
  { kind: 'albums' } | { kind: 'album'; album: ImmichAlbum } | { kind: Collection | PhotoCollection };

export interface AlbumEntry {
  id: string;
  title: string;
  count: number;
  cover: ReactNode;
  status?: ReactNode;
  open: () => void;
}

function AlbumCards({ entries, all, device }: { entries: AlbumEntry[]; all?: boolean; device?: boolean }) {
  const { t } = useTranslation();
  return (
    <div
      className={
        all
          ? 'grid grid-cols-2 gap-3 px-gutter landscape:grid-cols-4'
          : 'flex gap-3 overflow-x-auto px-gutter scrollbar-none'
      }
    >
      {entries.map(({ id, title, count, cover, status, open }) => {
        const description = t('video.timelapse.photoCount', { count });
        return (
          <button
            key={id}
            className={
              all
                ? 'relative aspect-[1.3] min-w-0 overflow-hidden rounded-[8px] text-start'
                : `flex shrink-0 flex-col gap-2 text-start ${device ? 'w-1/3' : 'w-2/5'}`
            }
            onClick={open}
            aria-label={title}
            aria-description={description}
          >
            <div
              className={`grid w-full place-items-center overflow-hidden bg-control text-muted [&>div]:size-full ${all ? 'absolute inset-0' : 'aspect-[1.25] rounded-[7px]'}`}
            >
              {cover || <Images />}
            </div>
            <span
              className={
                all
                  ? 'absolute inset-x-0 bottom-0 bg-linear-to-t from-black/85 to-transparent px-3 pt-8 pb-3 text-white'
                  : 'w-full'
              }
            >
              <span className="block truncate text-[0.94rem] leading-[1.3] font-semibold">{title}</span>
              <span className={`mt-[3px] block text-sm leading-[1.4] ${all ? '' : 'text-muted'}`}>
                {status ?? description}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

interface AlbumSectionProps {
  title: string;
  entries: AlbumEntry[];
  all: () => void;
  notice?: ReactNode;
  device?: boolean;
}

function AlbumSection({ title, entries, all, notice, device }: AlbumSectionProps) {
  const { t } = useTranslation();
  return (
    <section className="[section+&]:mt-3">
      <div className="mb-1 flex min-h-touch items-center justify-between gap-2 px-gutter">
        <h2 className="text-[1.06rem] leading-[1.3] font-semibold">{title}</h2>
        {(device || !!entries.length) && (
          <button
            className="-me-[5px] flex items-center justify-end gap-0.5 text-sm font-medium text-muted"
            aria-label={t('video.mediaPool.all') + ' · ' + title}
            onClick={all}
          >
            {t('video.mediaPool.all')}
            <ChevronRight className="rtl:rotate-180" size={16} />
          </button>
        )}
      </div>
      {notice}
      <AlbumCards entries={entries} device={device} />
    </section>
  );
}

interface CollectionRowProps {
  title: string;
  hint?: string;
  count?: number;
  Icon: LucideIcon;
  open: () => void;
}

export function CollectionRow({ title, hint, count, Icon, open }: CollectionRowProps) {
  return (
    <button
      className="flex min-h-[51px] w-full items-center gap-[14px] rounded-none px-gutter py-2 text-start text-[0.94rem] leading-[1.4]"
      onClick={open}
      aria-label={title}
      aria-description={count?.toString()}
    >
      <Icon className="shrink-0" size={21} />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {title}
        {hint && <small className="mt-[3px] block text-sm text-muted">{hint}</small>}
      </span>
      <span className="text-sm text-muted">{count}</span>
      <ChevronRight className="shrink-0 text-muted rtl:rotate-180" size={18} />
    </button>
  );
}

interface Props {
  timeline?: Timeline;
  active: boolean;
  recent: { count: number; open: () => void };
  pages: LibraryPage[];
  device: AlbumSectionProps;
  open: (page: LibraryPage) => void;
  back: () => void;
}

export default function PhotoLibrary({ timeline, active, pages, device, recent, open, back }: Props) {
  const { openPage } = useContext(MobileNavigation)!;
  const { t } = useTranslation();
  const current = pages.at(-1);
  const albums = useImmichAlbums({
    timeline,
    active,
    album: current?.kind === 'album' ? current.album : undefined,
    onSelect: (album) => open({ kind: 'album', album }),
    back,
  });
  const title = t('immich.section.albums');
  const favorites = usePhotoCollection(timeline, active, 'favorites');
  const offline = usePhotoCollection(timeline, active, 'offline');
  const favoriteTitle = t('contextMenus.albumIcons.favorites');
  const offlineTitle = t('mobile.offline.title');
  const selected =
    current?.kind === 'favorites'
      ? { ...favorites, title: favoriteTitle }
      : current?.kind === 'offline'
        ? { ...offline, title: offlineTitle }
        : undefined;
  const collectionHeader = selected && (
    <>
      <LibraryHeader title={selected.title} onBack={back} />
      {selected.error ? (
        <button className="min-h-touch px-gutter text-accent" onClick={selected.refresh}>
          {t(selected.error)} · {t('ui.errors.retry')}
        </button>
      ) : (
        !selected.photos && (
          <LoaderCircle aria-label={t('immich.settings.working')} className="mx-auto my-6 animate-spin text-accent" />
        )
      )}
    </>
  );
  const archive = t('mobile.organize.archive');
  const trash = t('mobile.organize.trash');
  const archiveCount = useCollectionCount(timeline, active, 'archive');
  const trashCount = useCollectionCount(timeline, active, 'trash');
  return (
    <>
      <div hidden={!!current} className="h-full overflow-y-auto pb-gutter">
        <LibraryHeader title={t('library.header.title')} />
        {timeline && (
          <AlbumSection
            title={title}
            entries={albums.entries}
            notice={albums.notice}
            all={() => open({ kind: 'albums' })}
          />
        )}
        <AlbumSection {...device} device />
        <CardNotices active={active && !current} />
        <section className="mt-3">
          <h2 className="flex min-h-touch items-center px-gutter text-[1.06rem] leading-[1.3] font-semibold">
            {t('mobile.collections')}
          </h2>
          {timeline && (
            <CollectionRow
              title={favoriteTitle}
              count={favorites.photos?.length}
              Icon={Heart}
              open={() => open({ kind: 'favorites' })}
            />
          )}
          <CollectionRow title={t('library.navigator.views.recentlyEdited')} Icon={History} {...recent} />
          {timeline ? (
            <>
              <CollectionRow
                title={offlineTitle}
                count={offline.photos?.length}
                Icon={CloudDownload}
                open={() => open({ kind: 'offline' })}
              />
              <hr className="mx-gutter my-1 border-line" />
              <CollectionRow
                title={archive}
                count={archiveCount}
                Icon={Archive}
                open={() => open({ kind: 'archive' })}
              />
              <CollectionRow title={trash} count={trashCount} Icon={Trash2} open={() => open({ kind: 'trash' })} />
            </>
          ) : (
            <CollectionRow
              title={t('mobile.deviceAlbums.connect')}
              hint={t('mobile.deviceAlbums.connectHint')}
              Icon={Cloud}
              open={() => openPage('settings')}
            />
          )}
        </section>
      </div>
      {pages[0]?.kind === 'albums' && (
        <div hidden={current?.kind !== 'albums'} className="h-full overflow-y-auto pb-gutter">
          <LibraryHeader title={title} onBack={back} />
          {albums.notice}
          <AlbumCards entries={albums.entries} all />
        </div>
      )}
      {albums.detail}
      {timeline &&
        selected &&
        (selected.photos ? (
          <ImmichLibrary key={current?.kind} timeline={timeline} photos={selected.photos} header={collectionHeader} />
        ) : (
          collectionHeader
        ))}
      {timeline && (current?.kind === 'archive' || current?.kind === 'trash') && (
        <ImmichLibrary
          key={current.kind}
          timeline={timeline}
          collection={current.kind}
          header={<LibraryHeader title={current.kind === 'archive' ? archive : trash} onBack={back} />}
        />
      )}
    </>
  );
}
