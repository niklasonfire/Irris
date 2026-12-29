import { savedHashes, rememberHashes } from './deviceHashes';
import { invoke } from '@tauri-apps/api/core';
import type { ImageFile } from '@rapidraw/types/library';
import { Images, ImageOff, LoaderCircle } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

export interface DevicePhoto {
  id: string;
  name: string;
  version: string;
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
  albums: Record<string, string>;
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

export function useDeviceAlbums(active: boolean) {
  const { t } = useTranslation();
  const [albums, setAlbums] = useState(savedAlbums);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [listed, setListed] = useState<string[]>();
  const [scanned, setScanned] = useState<Map<string, DevicePhoto>>();
  const [expanded, setExpanded] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!active || requesting || (!albums.length && !expanded)) return;
    function resume() {
      if (!document.hidden) setRevision((value) => value + 1);
    }
    document.addEventListener('visibilitychange', resume);
    let current = true;
    void invoke<Snapshot>('mobile_device_albums', { albums, request: false })
      .then((result) => {
        if (current) {
          setSnapshot(result);
          setListed(albums);
        }
      })
      .catch(() => {
        if (current) {
          setSnapshot(undefined);
          setListed(albums);
        }
      });
    return () => {
      document.removeEventListener('visibilitychange', resume);
      current = false;
    };
  }, [albums, active, expanded, revision, requesting]);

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
    for (const photo of snapshot?.photos ?? []) result.set(devicePath(photo), photo);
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
  const hashes = useRef(new Map<string, string>());
  const [checksums, setChecksums] = useState<Record<string, string>>({});
  useEffect(() => {
    let current = true;
    const cache = hashes.current;
    for (const key of cache.keys()) if (!photos.has(key)) cache.delete(key);
    setChecksums(Object.fromEntries(cache));
    async function scan() {
      if (!photos.size) return;
      if (!cache.size) {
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

  const toggle = (
    <button
      className="gallery-action aria-expanded:ring-1 aria-expanded:ring-inset aria-expanded:ring-marker"
      aria-label={t('mobile.device.title')}
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      <Images size={20} className={albums.length ? 'text-marker' : undefined} />
      {t('mobile.device.title')}
    </button>
  );
  const picker = expanded && (
    <div className="mx-gutter mb-2 max-h-[35vh] overflow-auto rounded-xl bg-panel p-4 text-sm">
      <h3 className="font-medium">{t('mobile.device.title')}</h3>
      {snapshot?.access === 'limited' && <p>{t('mobile.device.limited')}</p>}
      {snapshot?.access !== 'full' && (
        <button className="min-h-touch text-accent" disabled={requesting} onClick={() => requestAccess()}>
          {t('mobile.device.access')}
        </button>
      )}
      {snapshot && snapshot.access !== 'denied' && snapshot.original === false && (
        <button
          className="min-h-touch text-start text-marker"
          disabled={requesting}
          onClick={() => requestAccess(true)}
        >
          {t('mobile.device.original')}
        </button>
      )}
      {Object.entries(snapshot?.albums ?? {})
        .sort((a, b) => a[1].localeCompare(b[1]))
        .map(([id, name]) => (
          <label key={id} className="flex min-h-touch items-center gap-3">
            <input
              className="size-5 accent-marker"
              type="checkbox"
              checked={albums.includes(id)}
              onChange={(event) => {
                const next = event.target.checked ? [...albums, id] : albums.filter((entry) => entry !== id);
                localStorage.setItem(storage, JSON.stringify(next));
                setAlbums(next);
                if (!next.length) setSnapshot(undefined);
              }}
            />
            {name}
          </label>
        ))}
    </div>
  );
  const scanning = albums.length > 0 && (listed !== albums || scanned !== photos);
  return { photos, images, toggle, picker, checksums, scanning };
}

// Limit outstanding native calls, skipping tiles that already scrolled away.
let pending = Promise.resolve();
export function useDeviceImage(photo?: DevicePhoto) {
  const [src, setSrc] = useState<string | null>();
  const id = photo?.id;
  useEffect(() => {
    if (!id) return;
    let active = true;
    const load = async () => {
      if (!active) return;
      try {
        const data = await invoke<string>('mobile_device_image', { id, preview: false });
        if (active) setSrc('data:image/jpeg;base64,' + data);
      } catch {
        if (active) setSrc(null);
      }
    };
    pending = pending.then(load);
    return () => {
      active = false;
    };
  }, [id]);
  return id ? src : undefined;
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
