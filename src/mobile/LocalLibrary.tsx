import { ReopenPhoto } from './OpenPhoto';
import { externalEdit } from './recentEdits';
import { useIdleThumbnails } from './useIdleThumbnails';
import { DeviceTile, isDevicePath, type useDeviceAlbums, type DevicePhoto } from './DeviceAlbums';
import type { SelectionTools } from './SelectionTools';
import { ActionMenu } from './ImmichActionUI';
import { ImmichActions } from './ImmichActions';
import { localOriginals, type GalleryItem } from './gallery';
import type { Photo } from './ImmichThumbnail';
import { useDeferDownloads, useGalleryChecksums } from './useGalleryChecksums';
import { ImmichLibrary, LibraryHeader, type Timeline } from './ImmichLibrary';
import { closeMergeModal, closeTopModal, openMergeModal, useUIStore } from '@rapidraw/store/useUIStore';
import { useProductivityActions } from '@rapidraw/hooks/useProductivityActions';
import { setPreviewAspect } from './editorPreview';
import { PhotoInfo, usePhotoGestures, useDevicePreview } from './ImmichViewer';
import { captureMoment } from '@rapidraw/utils/exif';
import { Info, ZoomIn, ZoomOut } from 'lucide-react';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ImageOff, LoaderCircle } from 'lucide-react';
import { Invokes } from '@rapidraw/types/invokes';
import type { ImageFile } from '@rapidraw/types/library';
import type { OutputActions } from './MobileExport';
import MobileEditor from './MobileEditor';

const MergeModal = lazy(() => import('@rapidraw/components/modals/MergeModal'));
const CollageModal = lazy(() => import('@rapidraw/components/modals/CollageModal'));
const noRemoteTargets: Photo[] = [];
interface DeviceSources {
  token: string;
  paths: string[];
}

function releaseSources(token: string) {
  void invoke('mobile_device_release', { token }).catch(() => {});
}

interface Thumbnail {
  path: string;
  thumbnailPath: string;
  previewPath: string;
}

export interface LocalSubset {
  key: string;
  header: ReactNode;
  images?: ImageFile[];
  photos?: Photo[];
  editPreviews?: ReadonlyMap<string, string>;
  select: (items: GalleryItem[]) => GalleryItem[];
}

interface LocalLibraryProps extends Pick<OutputActions, 'localTarget'> {
  active: boolean;
  device: ReturnType<typeof useDeviceAlbums>;
  subset?: LocalSubset;
  onUpload?: (paths: string[]) => void;
  timeline?: Timeline;
  selected: string | null;
  onSelect: (path: string | null) => void;
}

function nameOf(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}

export default function LocalLibrary({
  active: visible,
  device,
  subset,
  onUpload,
  timeline,
  selected,
  onSelect,
  localTarget,
}: LocalLibraryProps) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<{ source?: Timeline; items: Photo[] }>();
  const [editing, setEditing] = useState<{ device?: DevicePhoto }>();
  const virtual = selected?.includes('?vc=');
  const external = !!selected && externalEdit(selected);
  const [images, setImages] = useState<ImageFile[]>();
  const [thumbnails, setThumbnails] = useState<Record<string, Thumbnail | null>>({});
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [exporting, setExporting] = useState(false);

  const combined = useMemo(
    () => (!device.gallery.length ? images : [...(images ?? []), ...device.gallery]),
    [images, device.gallery],
  );
  const [finishSelection, setFinishSelection] = useState<() => void>();
  const [collage, setCollage] = useState<{ path: string }[]>();
  const merge = useUIStore((s) => s.mergeModalState);
  const actions = useProductivityActions(async () => setRevision((n) => n + 1));
  const [copying, setCopying] = useState<'pending' | 'failed'>();
  const pendingCopy = useRef<AbortController | null>(null);
  const [sourceToken, setSourceToken] = useState<string>();
  useEffect(() => () => pendingCopy.current?.abort(), []);
  useEffect(
    () => () => {
      if (sourceToken) releaseSources(sourceToken);
    },
    [sourceToken],
  );
  if (sourceToken && !merge.isOpen && !collage) setSourceToken(undefined);

  const compose: SelectionTools['actions']['compose'] = async (kind, paths, finish) => {
    const devices = paths.filter(isDevicePath);
    if (devices.length) {
      const current = new AbortController();
      pendingCopy.current = current;
      setCopying('pending');
      try {
        const { token, paths: copies } = await invoke<DeviceSources>('mobile_device_sources', { paths: devices });
        if (current.signal.aborted) return releaseSources(token);
        setSourceToken(token);
        const files = new Map(devices.map((key, index) => [key, copies[index]]));
        paths = paths.map((path) => files.get(path) ?? path);
        setCopying(undefined);
      } catch {
        if (!current.signal.aborted) setCopying('failed');
        return;
      } finally {
        if (pendingCopy.current === current) pendingCopy.current = null;
      }
    }
    if (kind === 'collage') setCollage(paths.map((path) => ({ path })));
    else {
      setFinishSelection(() => finish);
      openMergeModal(kind, paths);
    }
  };

  useEffect(() => {
    if (!visible || (!merge.isOpen && !collage)) return;
    const back = (event: Event) => {
      event.preventDefault();
      if (closeTopModal()) return;
      if (merge.isOpen) closeMergeModal();
      else if (collage) setCollage(undefined);
    };
    window.addEventListener('mobile-back', back);
    return () => window.removeEventListener('mobile-back', back);
  }, [visible, merge.isOpen, collage]);

  const [linked, setLinked] = useState<boolean>();
  const [exported, setExported] = useState<boolean>();

  useEffect(() => {
    if (!selected || virtual || external || isDevicePath(selected)) return;
    let active = true;
    void invoke<boolean>('mobile_document_status', { path: selected, persist: false })
      .catch(() => false)
      .then((value) => {
        if (active) setLinked(value);
      });
    return () => {
      active = false;
    };
  }, [selected, virtual, external]);

  async function onPersist() {
    setLinked(await invoke<boolean>('mobile_document_status', { path: selected, persist: true }).catch(() => false));
    setExported(undefined);
  }

  async function exportPair() {
    setExporting(true);
    try {
      const result = await invoke<boolean | null>('mobile_export_pair', { path: selected });
      setExported(result ?? undefined);
    } catch {
      setExported(false);
    } finally {
      setExporting(false);
    }
  }

  useEffect(() => {
    let active = true;
    let root: string | undefined;
    let refresh: number | undefined;
    const update = (items: Thumbnail[]) => {
      if (!active) return;
      setThumbnails((previous) => ({ ...previous, ...Object.fromEntries(items.map((item) => [item.path, item])) }));
      setBroken((current) => {
        if (!current.size) return current;
        const next = new Set(current);
        for (const item of items) next.delete(item.path);
        return next;
      });
    };
    const listeners = [
      // Recursive listings can return the previous index before RapidRAW verifies new imports.
      listen<{ path: string }>('library-folder-changed', ({ payload: { path } }) => {
        if (!active || !root || (path !== root && !path.startsWith(root + '/'))) return;
        window.clearTimeout(refresh);
        refresh = window.setTimeout(() => setRevision((value) => value + 1), 150);
      }),
      listen<Thumbnail>('thumbnail-generated', ({ payload }) => update([payload])),
      listen<Thumbnail[]>('thumbnails-cached', ({ payload }) => update(payload)),
      listen<{ path: string }>('thumbnail-generation-error', ({ payload }) => {
        if (!active) return;
        markBroken(payload.path);
        setThumbnails((previous) => ({ ...previous, [payload.path]: null }));
      }),
    ];
    async function load() {
      root = await invoke<string>(Invokes.GetOrCreateInternalLibraryRoot);
      await Promise.all(listeners);
      if (!active) return;
      const photos = await invoke<ImageFile[]>(Invokes.ListImagesRecursive, { path: root });
      if (active)
        setImages(
          photos
            .filter((image) => !image.is_video && !image.is_video_project && !image.is_cloud_placeholder)
            .sort((a, b) => b.modified - a.modified),
        );
    }
    void load().catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
      window.clearTimeout(refresh);
      listeners.forEach((listener) => void listener.then((stop) => stop()));
    };
  }, [revision]);

  const { checksums, cached, scanning, missing } = useGalleryChecksums(images, timeline, () => setFailed(true));
  const combinedChecksums = useMemo(() => ({ ...checksums, ...device.checksums }), [checksums, device.checksums]);
  const [broken, setBroken] = useState(new Set<string>());
  function markBroken(path: string) {
    setBroken((current) => new Set(current).add(path));
  }
  const unavailable = useMemo(() => new Set([...missing, ...broken]), [missing, broken]);
  const currentImages = subset?.images ?? combined;
  const originals = useMemo(
    () => localOriginals(currentImages ?? [], combinedChecksums, unavailable),
    [currentImages, combinedChecksums, unavailable],
  );
  const pending = scanning || device.scanning;
  const deferDownloads = useDeferDownloads(pending);
  useIdleThumbnails(timeline, combined, combinedChecksums, unavailable, pending);
  function preview(item: Photo | string) {
    const path = typeof item === 'string' ? item : item.checksum && originals.get(item.checksum);
    if (path && isDevicePath(path) && !device.photos.has(path)) return;
    return path ? (thumbnails[path] ?? { path, device: device.photos.get(path) }) : undefined;
  }

  function openLocal(path: string | null) {
    setLinked(undefined);
    setExported(undefined);
    onSelect(path);
  }

  const selectedFile = selected && currentImages?.find((image) => image.path === selected);
  const missingEdit = !!subset?.editPreviews && (!selectedFile || selectedFile.is_offline);
  const photo = selected ? (missingEdit ? null : thumbnails[selected]) : undefined;
  const camera = selected ? device.photos.get(selected) : undefined;
  // Metadata can point at a different asset until the device checksum is known.
  const provisional = selected && camera && !device.checksums[selected] && (device.scanning || camera.original);
  // Keep the Photos viewport mounted and reuse its loaded timeline for matching,
  // but never send a subset selection or viewer to the hidden grid.
  function grid(view?: LocalSubset) {
    const active = view === subset;
    const matches = loaded && loaded.source === timeline ? loaded.items : timeline?.items;
    return (
      <div key={view?.key ?? 'photos'} className="h-full" hidden={!active}>
        <ImmichLibrary
          key={timeline?.scope}
          timeline={timeline}
          onTimeline={view ? undefined : setLoaded}
          photos={view && (view.photos ?? matches ?? [])}
          header={view?.header ?? <LibraryHeader title={t('video.timelapse.photos')} />}
          local={{
            select: view?.select,
            editPreviews: view?.editPreviews,
            images: view?.images ?? combined,
            devices: device.photos,
            checksums: combinedChecksums,
            scanning: deferDownloads,
            unavailable,
            preview,
            cached,
            selected: active ? selected : null,
            inert: !!selected || merge.isOpen || !!collage || !!copying,
            actions: {
              upload: onUpload,
              compose,
            },
            open: openLocal,
            failed: () => setFailed(true),
            toolbar: !view && (
              <>
                {failed && (
                  <div role="alert" className="flex flex-col items-center gap-4 p-6 text-center">
                    {t('mobile.libraryFailed')}
                    <button
                      className="min-h-touch px-gutter text-accent"
                      onClick={() => {
                        setFailed(false);
                        setRevision((value) => value + 1);
                      }}
                    >
                      {t('ui.errors.retry')}
                    </button>
                  </div>
                )}
                {!images && !failed && <LoaderCircle className="mx-auto animate-spin" />}
              </>
            ),
            tile: ({ path, is_offline }) => {
              const media = device.photos.get(path);
              if (media)
                return (
                  <DeviceTile key={path} photo={media} failed={() => markBroken(path)} open={() => openLocal(path)} />
                );
              const thumbnail = thumbnails[path];
              const editPreview = view?.editPreviews?.get(path);
              return (
                <button
                  key={path}
                  data-path={is_offline && view?.editPreviews ? undefined : path}
                  aria-label={nameOf(path)}
                  className="relative grid aspect-square w-full grid-cols-1 grid-rows-1 place-items-center overflow-hidden bg-control active:opacity-70"
                  onClick={() => openLocal(path)}
                >
                  {editPreview ? (
                    <img src={editPreview} className="size-full object-cover" alt="" />
                  ) : thumbnail ? (
                    <img
                      src={convertFileSrc(thumbnail.thumbnailPath)}
                      onError={() => {
                        markBroken(path);
                        setThumbnails((previous) => ({ ...previous, [path]: null }));
                      }}
                      alt=""
                      loading="lazy"
                      className="h-full w-full object-cover"
                    />
                  ) : thumbnail === null || is_offline ? (
                    <ImageOff />
                  ) : null}
                </button>
              );
            },
            viewer: (navigate, openRemote, tools, item) =>
              active &&
              selected &&
              !editing && (
                <LocalViewer
                  key={selected}
                  path={selected}
                  image={images?.find((item) => item.path === selected)}
                  photo={photo}
                  editPreview={view?.editPreviews?.get(selected)}
                  device={camera}
                  offline={!!timeline?.offline}
                  remote={provisional || item?.uncertainMatch ? undefined : item?.remote}
                  unavailable={!external && (unavailable.has(selected) || !selectedFile || !!missingEdit)}
                  openRemote={(item) => {
                    onSelect(null);
                    openRemote(item);
                  }}
                  failed={() => markBroken(selected)}
                  close={() => onSelect(null)}
                  navigate={(direction) => {
                    if (!exporting) navigate(direction);
                  }}
                  notice={
                    exported !== undefined ? (
                      <p role={exported ? 'status' : 'alert'}>
                        {t(exported ? 'export.status.success' : 'export.status.failed')}
                      </p>
                    ) : linked === false ? (
                      <div role="status" className="text-xs">
                        {t('mobile.storage.localCopy')}
                        <div dir="ltr" className="break-all">
                          {selected}
                        </div>
                      </div>
                    ) : undefined
                  }
                >
                  {(showInfo) => (
                    <ImmichActions
                      scope={timeline?.scope ?? ''}
                      offline={timeline?.offline}
                      photos={noRemoteTargets}
                      items={item ? [item] : []}
                      local={tools}
                      finish={() => onSelect(null)}
                      localViewer={{
                        edit: () => setEditing({ device: camera }),
                        info: showInfo,
                        exportPair: virtual || external || camera ? undefined : exportPair,
                        busy: exporting,
                      }}
                    />
                  )}
                </LocalViewer>
              ),
          }}
        />
      </div>
    );
  }
  return (
    <>
      {grid()}
      {subset && grid(subset)}
      {copying && (
        <ActionMenu
          remote={false}
          title={t('mobile.actions.more')}
          name={t('mobile.device.title')}
          close={() => {
            pendingCopy.current?.abort();
            setCopying(undefined);
          }}
        >
          {copying === 'pending' ? (
            <p role="status">{t('immich.settings.working')}</p>
          ) : (
            <p role="alert">{t('mobile.openFailed')}</p>
          )}
        </ActionMenu>
      )}
      <div className="composite-dialogs">
        <Suspense fallback={<LoaderCircle className="fixed inset-0 z-50 m-auto animate-spin" />}>
          {merge.isOpen && (
            <MergeModal
              state={merge}
              loadingImageUrl={null}
              onStart={actions.handleStartMerge}
              onSettingsChange={actions.handleMergeSettingsChange}
              onSave={actions.handleSaveMerge}
              onClose={closeMergeModal}
              onOpenFile={(path) => {
                finishSelection?.();
                setEditing({});
                setLinked(undefined);
                setExported(undefined);
                onSelect(path);
              }}
            />
          )}
          {collage && (
            <CollageModal
              isOpen
              sourceImages={collage}
              onClose={() => setCollage(undefined)}
              onSave={actions.handleSaveCollage}
            />
          )}
        </Suspense>
      </div>
      {selected && editing && (external || editing.device) && (
        <ReopenPhoto key={selected} path={selected} device={editing.device} close={() => setEditing(undefined)} />
      )}
      {selected && editing && !external && !editing.device && (
        <MobileEditor
          key={selected}
          path={selected}
          preview={photo ? convertFileSrc(photo.previewPath) : undefined}
          onPersist={virtual ? undefined : onPersist}
          onCopyCreated={(path) => {
            setRevision((n) => n + 1);
            setLinked(undefined);
            setExported(undefined);
            onSelect(path);
          }}
          localTarget={virtual ? undefined : localTarget}
          onClose={() => setEditing(undefined)}
        />
      )}
    </>
  );
}

function LocalViewer({
  path,
  image,
  photo,
  editPreview,
  device,
  remote,
  offline,
  unavailable,
  openRemote,
  close,
  navigate,
  failed,
  notice,
  children,
}: {
  path: string;
  image?: ImageFile;
  photo?: Thumbnail | null;
  editPreview?: string;
  device?: DevicePhoto;
  remote?: Photo;
  offline: boolean;
  unavailable: boolean;
  openRemote: (item: Photo) => void;
  close: () => void;
  navigate: (direction: number) => void;
  failed: () => void;
  notice?: ReactNode;
  children: (showInfo: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const [info, setInfo] = useState(false);
  const [loaded, setLoaded] = useState<string>();
  const [previewFailed, setPreviewFailed] = useState(false);
  const retain = offline && !!loaded && loaded === photo?.previewPath && !previewFailed;
  const [fallback, setFallback] = useState(remote);
  if (remote && remote !== fallback) setFallback(remote);
  useEffect(() => {
    if (!unavailable || retain) return;
    if (fallback) openRemote(fallback);
    else if (isDevicePath(path) && !device) close();
  }, [unavailable, fallback, retain, openRemote, close, path, device]);
  useEffect(() => {
    if (!isDevicePath(path) && !externalEdit(path) && photo === undefined)
      void invoke('update_thumbnail_queue', { paths: [path] }).catch(failed);
  }, [path, photo]);
  // A camera match can arrive after opening the photo, when the checksum scan completes.
  const matched = device && remote;
  useLayoutEffect(() => {
    if (matched) openRemote(matched);
  }, [matched, openRemote]);
  const preview = useDevicePreview(matched ? undefined : device);
  useEffect(() => {
    if (preview === null && !unavailable) failed();
  }, [preview, unavailable, failed]);
  const { date, time } = captureMoment(image?.exif);
  const facts = {
    originalFileName: device?.name ?? nameOf(path),
    width: device?.width || Number(image?.exif?.ExifImageWidth || image?.exif?.PixelXDimension) || null,
    height: device?.height || Number(image?.exif?.ExifImageHeight || image?.exif?.PixelYDimension) || null,
    fileCreatedAt: device ? new Date(device.modified * 1000).toISOString() : date && time ? date + 'T' + time : null,
  };
  const { handlers, imageRatio, imageStyle, zoomed, toggleZoom } = usePhotoGestures(facts, (x, y) => {
    if (info) setInfo(false);
    else if (Math.abs(x) > Math.abs(y)) navigate(x < 0 ? 1 : -1);
    else if (y < 0) setInfo(true);
    else close();
  });
  useEffect(() => {
    if (!info) return;
    function back(event: Event) {
      event.preventDefault();
      setInfo(false);
    }
    window.addEventListener('mobile-back', back);
    return () => window.removeEventListener('mobile-back', back);
  }, [info]);
  const button = 'icon-button';
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={facts.originalFileName}
      className="photo-screen z-20 flex overflow-hidden"
    >
      <div className="viewer-area grid place-items-center" {...handlers}>
        {editPreview || photo || preview ? (
          <img
            className="viewer-image"
            style={imageStyle}
            src={editPreview ?? preview ?? convertFileSrc(previewFailed ? photo!.thumbnailPath : photo!.previewPath)}
            alt={facts.originalFileName}
            onLoad={({ currentTarget }) => {
              setLoaded(photo?.previewPath);
              imageRatio.current = setPreviewAspect(currentTarget);
            }}
            onError={() => {
              setPreviewFailed(true);
              failed();
            }}
          />
        ) : photo === null || preview === null || externalEdit(path) ? (
          <p role="alert">{t('mobile.openFailed')}</p>
        ) : (
          <LoaderCircle className="animate-spin" />
        )}
      </div>
      <div className="viewer-header" onPointerDown={handlers.onPointerDown}>
        <button className={button} aria-label={t('modals.culling.close')} onClick={info ? () => setInfo(false) : close}>
          <ArrowLeft className="rtl:rotate-180" />
        </button>
        <span className="truncate font-medium">{facts.originalFileName}</span>
        <button
          className={button + ' ms-auto'}
          onClick={toggleZoom}
          aria-label={t(zoomed ? 'ui.bottomBar.zoomLabelReset' : 'modals.transform.zoomInTooltip')}
        >
          {zoomed ? <ZoomOut /> : <ZoomIn />}
        </button>
        <button
          className={button}
          aria-expanded={info}
          onClick={() => setInfo(!info)}
          aria-label={t('editor.metadata.title')}
        >
          <Info />
        </button>
      </div>
      {!unavailable && (
        <div className={'viewer-actions items-center' + (info ? ' invisible' : '')} inert={info}>
          <div className="w-full shrink-0 touch-pan-y text-sm text-muted" onPointerDown={handlers.onPointerDown}>
            <div className="grid min-h-touch place-items-center">{notice ?? t('mobile.deviceAlbums.title')}</div>
          </div>
          {children(() => setInfo(true))}
        </div>
      )}
      {info && <PhotoInfo photo={facts} close={() => setInfo(false)} />}
    </div>
  );
}
