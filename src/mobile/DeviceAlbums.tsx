import { SettingSwitch } from './SettingSwitch';
import { useLocalThumbnail } from './useLocalThumbnail';
import { savedHashes, rememberHashes } from './deviceHashes';
import { invoke } from '@tauri-apps/api/core';
import type { AlbumEntry } from './Library';
import type { ImageFile } from '@rapidraw/types/library';
import { ChevronRight, Images, ImageOff, LoaderCircle } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

export interface DevicePhoto {
  id: string;
  album: string;
  name: string;
  version: string;
  volume?: string;
  modified: number;
  original: boolean;
  taken: number;
  width: number;
  height: number;
}
const prefix = 'device:';
export function isDevicePath(path: string) {
  return path.startsWith(prefix);
}
function devicePath(photo: DevicePhoto) {
  return prefix + photo.id + ':' + photo.version;
}

interface Snapshot {
  original: boolean;
  access: 'full' | 'limited' | 'denied';
  albums: Record<string, { title: string; count: number; cover: Pick<DevicePhoto, 'id' | 'version'> }>;
  photos: DevicePhoto[];
}

const storage = 'irris-device-albums';
function savedAlbums(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(storage) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export type DeviceAlbum = { id: string; title: string };

export function useDeviceAlbums(browse: boolean, opened: string | undefined, open: (album: DeviceAlbum) => void) {
  const { t } = useTranslation();
  const [albums, setAlbums] = useState(savedAlbums);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [listed, setListed] = useState<string[]>();
  const [scanned, setScanned] = useState<Map<string, DevicePhoto>>();
  // Opening a hidden album temporarily includes its rows in the native query, never in Photos.
  const requested = useMemo(
    () => (opened && !albums.includes(opened) ? [...albums, opened] : albums),
    [albums, opened],
  );
  const [requesting, setRequesting] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [revision, setRevision] = useState(0);

  const enabled = browse || !!requested.length;
  useEffect(() => {
    if (!enabled || requesting) {
      // No resume listener while idle or inside the Android permission picker.
      // Discard covers too, so access must be revalidated before the next display.
      setSnapshot(undefined);
      setListed(undefined);
      return;
    }
    let current = true;
    function resume() {
      if (document.hidden) {
        current = false;
        setSnapshot(undefined);
        setListed(undefined);
      } else setRevision((value) => value + 1);
    }
    document.addEventListener('visibilitychange', resume);
    void invoke<Snapshot>('mobile_device_albums', { albums: requested, request: false })
      .then((result) => {
        if (current) {
          setSnapshot(result);
          setListed(requested);
        }
      })
      .catch(() => {
        if (current) {
          setSnapshot(undefined);
          setListed(requested);
        }
      });
    return () => {
      document.removeEventListener('visibilitychange', resume);
      current = false;
    };
  }, [requested, enabled, revision, requesting]);

  async function requestAccess(original = false) {
    setRequesting(true);
    try {
      await invoke('mobile_device_albums', { albums: [], request: true, original });
    } catch {
      setSnapshot(undefined);
    } finally {
      setRequesting(false);
    }
  }

  const photos = useMemo(() => {
    const result = new Map<string, DevicePhoto>();
    if (snapshot && snapshot.access !== 'denied') {
      for (const photo of snapshot.photos ?? []) result.set(devicePath(photo), photo);
    }
    return result;
  }, [snapshot]);
  const images = useMemo(
    () =>
      Array.from(photos, ([path, { modified }]): ImageFile => ({
        path,
        modified,
        is_edited: false,
        rating: 0,
        flag: null,
        label: null,
        keywords: [],
        from_ai: [],
        is_raw: false,
        needs_ai: false,
      })),
    [photos],
  );
  const gallery = useMemo(() => {
    const visible = new Set(albums);
    return images.filter(({ path }) => visible.has(photos.get(path)!.album));
  }, [albums, images, photos]);
  const albumImages = useMemo(
    () => (opened ? images.filter(({ path }) => photos.get(path)!.album === opened) : []),
    [opened, images, photos],
  );
  const hashes = useRef(new Map<string, string>());
  const [checksums, setChecksums] = useState<Record<string, string>>({});
  useEffect(() => {
    let current = true;
    const cache = hashes.current;
    for (const key of cache.keys()) if (!photos.has(key)) cache.delete(key);
    setChecksums(Object.fromEntries(cache));
    async function scan() {
      if (!photos.size) return;
      if (cache.size < photos.size) {
        const saved = await savedHashes().catch(() => undefined);
        if (!current) return;
        for (const [path, hash] of saved ?? []) if (photos.has(path)) cache.set(path, hash);
        setChecksums(Object.fromEntries(cache));
      }
      const remaining = [...photos].filter(([key]) => !cache.has(key)).sort((a, b) => b[1].modified - a[1].modified);
      for (let i = 0; current && i < remaining.length; i += 32) {
        const batch = remaining.slice(i, i + 32);
        const result = await invoke<Record<string, string>>('mobile_device_checksums', {
          ids: batch.map(([, photo]) => photo.id),
          versions: batch.map(([, photo]) => photo.version),
        });
        if (!current) return;
        const entries: [string, string, string][] = [];
        for (const [key, photo] of batch) {
          const hash = result[photo.id];
          if (!hash) continue;
          cache.set(key, hash);
          entries.push([photo.id, key, hash]);
        }
        if (entries.length) void rememberHashes(entries).catch(() => {});
        setChecksums(Object.fromEntries(cache));
      }
    }
    void scan()
      .catch(() => {})
      .finally(() => {
        if (current) setScanned(photos);
      });
    return () => {
      current = false;
    };
  }, [photos]);

  const entries = Object.entries(snapshot?.access === 'denied' ? {} : (snapshot?.albums ?? {}))
    .sort(([, a], [, b]) => b.count - a.count || a.title.localeCompare(b.title))
    .map(([id, { title, count, cover }]): AlbumEntry => ({
      id,
      title,
      count,
      cover: <DeviceCover key={cover.id + ':' + cover.version} photo={cover} />,
      open: () => open({ id, title }),
    }));
  const loading = listed !== requested;
  const notice =
    loading && (!snapshot || (opened && !albumImages.length)) ? (
      <LoaderCircle aria-label={t('immich.settings.working')} className="mx-auto my-6 animate-spin text-accent" />
    ) : (
      <div className="px-gutter text-sm text-muted">
        {snapshot?.access === 'limited' && <p>{t('mobile.device.limited')}</p>}
        {snapshot?.access !== 'full' && (
          <button
            className="block min-h-touch text-start text-accent"
            disabled={requesting}
            onClick={() => requestAccess()}
          >
            {t('mobile.device.access')}
          </button>
        )}
        {snapshot?.access === 'full' && !entries.length && <p>{t('library.folders.noAlbums')}</p>}
      </div>
    );

  function toggle(id: string) {
    const next = albums.includes(id) ? albums.filter((entry) => entry !== id) : [...albums, id];
    try {
      localStorage.setItem(storage, JSON.stringify(next));
      setAlbums(next);
      setSaveFailed(false);
    } catch {
      setSaveFailed(true);
    }
  }
  const manager = (
    <div className="pb-gutter leading-normal [overflow-wrap:anywhere]">
      <p className="px-gutter text-[0.875rem] text-muted">{t('mobile.deviceAlbums.hint')}</p>
      {notice}
      {entries.map(({ id, title, count, cover, open }) => (
        <button
          key={id}
          aria-label={title}
          className="flex min-h-14 w-full items-center gap-[14px] rounded-none px-gutter py-3 text-start text-[0.94rem]"
          onClick={open}
        >
          <span className="grid size-touch shrink-0 place-items-center overflow-hidden rounded-md bg-control">
            {cover}
          </span>
          <span className="min-w-0 flex-1">
            {title}
            <small className="mt-[3px] block text-sm text-muted">{t('video.timelapse.photoCount', { count })}</small>
          </span>
          <ChevronRight className="shrink-0 text-muted rtl:rotate-180" size={18} />
        </button>
      ))}
      {!!entries.length && (
        <>
          <hr className="mx-gutter my-3 border-line" />
          <h2 className="mb-1 flex min-h-touch items-center px-gutter text-[1.06rem] font-semibold">
            {t('mobile.deviceAlbums.show')}
          </h2>
          <div className="px-1">
            {entries.map(({ id, title }) => (
              <SettingSwitch key={id} title={title} checked={albums.includes(id)} onChange={() => toggle(id)} />
            ))}
          </div>
          {saveFailed && (
            <p role="alert" className="px-gutter text-sm text-error">
              {t('mobile.album.storage')}
            </p>
          )}
          <p className="p-gutter text-[0.875rem] text-muted">{t('mobile.deviceAlbums.hidden')}</p>
        </>
      )}
      {snapshot && snapshot.access !== 'denied' && snapshot.original === false && (
        <button
          className="min-h-touch px-gutter text-start text-sm text-marker"
          disabled={requesting}
          onClick={() => requestAccess(true)}
        >
          {t('mobile.device.original')}
        </button>
      )}
    </div>
  );
  const scanning = requested.length > 0 && (loading || scanned !== photos);
  return { photos, gallery, albumImages, entries, manager, notice, checksums, scanning };
}

function DeviceCover({ photo }: { photo: Pick<DevicePhoto, 'id' | 'version'> }) {
  const tile = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(tile.current!);
    return () => observer.disconnect();
  }, []);
  const src = useDeviceImage(visible ? photo : undefined);
  return (
    <div ref={tile} className="grid size-full place-items-center overflow-hidden">
      {src ? <img src={src} alt="" className="size-full object-cover" /> : <Images className="text-muted" />}
    </div>
  );
}

async function thumbnail(id: string) {
  const data = await invoke<string>('mobile_device_image', { id, preview: false });
  return 'data:image/jpeg;base64,' + data;
}

export function useDeviceImage(photo?: Pick<DevicePhoto, 'id' | 'version'>) {
  return useLocalThumbnail(photo?.id, thumbnail, photo?.version);
}

export function DeviceTile({ photo, open, failed }: { photo: DevicePhoto; open: () => void; failed: () => void }) {
  const src = useDeviceImage(photo);
  const reportFailure = useEffectEvent(failed);
  useEffect(() => {
    if (src === null) reportFailure();
  }, [src]);
  return (
    <button
      aria-label={photo.name}
      className="grid aspect-square w-full place-items-center overflow-hidden bg-control"
      onClick={open}
    >
      {src ? (
        <img src={src} onError={failed} alt="" className="h-full w-full object-cover" />
      ) : src === null ? (
        <ImageOff />
      ) : (
        <LoaderCircle className="animate-spin" />
      )}
    </button>
  );
}
