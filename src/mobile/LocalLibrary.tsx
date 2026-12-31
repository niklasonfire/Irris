import { useIdleThumbnails } from './useIdleThumbnails';
import { DeviceTile, isDevicePath, useDeviceAlbums, type DevicePhoto } from './DeviceAlbums';
import type { SelectionTools } from './SelectionTools';
import { ActionMenu } from './ImmichActionUI';
import { localOriginals } from './gallery';
import { ArchiveShortcuts, type Collection } from './ImmichArchive';
import type { Photo } from './ImmichThumbnail';
import { useDeferDownloads, useGalleryChecksums } from './useGalleryChecksums';
import { ImmichLibrary, type Timeline } from './ImmichLibrary';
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
import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen, ImagePlus, ArrowLeft, ImageOff, LoaderCircle, SlidersHorizontal } from 'lucide-react';
import { Invokes } from '@rapidraw/types/invokes';
import type { ImageFile } from '@rapidraw/types/library';
import type { OutputActions } from './MobileExport';
import MobileEditor from './MobileEditor';
import { ImportResults, type ImportBatch } from './ImportResults';
import { originalUploads, UploadButton, UploadList } from './OriginalUploads';
import { importPhotos } from './photoImport';

const MergeModal = lazy(() => import('@rapidraw/components/modals/MergeModal'));
const CollageModal = lazy(() => import('@rapidraw/components/modals/CollageModal'));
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

interface LocalLibraryProps extends Pick<OutputActions, 'localTarget'> {
  active: boolean;
  openCollection: (collection: Collection) => void;
  timeline?: Timeline;
  selected: string | null;
  onSelect: (path: string | null) => void;
}

function nameOf(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}

export default function LocalLibrary({
  active: visible,
  openCollection,
  timeline,
  selected,
  onSelect,
  localTarget,
}: LocalLibraryProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const virtual = selected?.includes('?vc=');
  const [images, setImages] = useState<ImageFile[]>();
  const [thumbnails, setThumbnails] = useState<Record<string, Thumbnail | null>>({});
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState(false);

  const device = useDeviceAlbums(visible);
  const combined = useMemo(
    () => (!device.images.length ? images : [...(images ?? []), ...device.images]),
    [images, device.images],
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

  const [batch, setBatch] = useState<ImportBatch>();
  const showingBatch = !!batch;
  const [files, setFiles] = useState<string[]>();
  const [single, setSingle] = useState<{ name: string; uri: string }>();
  const [linked, setLinked] = useState<boolean>();
  const [exported, setExported] = useState<boolean>();

  const [uploads, setUploads] = useState<ReturnType<typeof originalUploads>>();
  const [showUploads, setShowUploads] = useState(false);
  if (uploads && uploads.scope !== localTarget?.scope) {
    setUploads(undefined);
    setShowUploads(false);
  }
  useEffect(() => uploads?.clear, [uploads]);

  function enqueue(paths: string[]) {
    if (!localTarget) return;
    const queue = uploads ?? originalUploads(localTarget);
    setBatch(undefined);
    setUploads(queue);
    void queue.add(paths);
    setShowUploads(true);
  }

  function closePicker() {
    setShowUploads(false);
    setBatch(undefined);
    setFiles(undefined);
    setSingle(undefined);
    setImportError(false);
  }

  useEffect(() => {
    if (!visible || (!files && !single && !showingBatch && !showUploads)) return;
    function back(event: Event) {
      event.preventDefault();
      if (!importing) closePicker();
    }
    window.addEventListener('mobile-back', back);
    return () => window.removeEventListener('mobile-back', back);
  }, [visible, files, single, showingBatch, showUploads, importing]);

  async function pick(action: () => Promise<void>) {
    setImporting(true);
    setImportError(false);
    try {
      await action();
    } catch {
      setImportError(true);
    } finally {
      setImporting(false);
    }
  }

  async function pickPhotos() {
    const uris = await invoke<string[] | null>('mobile_pick_photos');
    if (!uris?.length) return;
    const resolveName = (uriStr: string) => invoke<string>('resolve_android_content_uri_name', { uriStr });
    if (uris.length === 1) {
      const [uri] = uris;
      setSingle({ name: await resolveName(uri), uri });
      return;
    }
    const items: ImportBatch['items'] = [];
    setBatch({ total: uris.length, items: [] });
    for await (const progress of importPhotos(uris, {
      resolveName,
      copy: ({ name, uri }) => invoke<string>('mobile_import_document', { name, uri, sidecar: null }),
    })) {
      items[progress.index] = progress;
      setBatch({ total: uris.length, items: [...items] });
    }
    setRevision((value) => value + 1);
  }

  async function pickFolder() {
    const names = await invoke<string[] | null>('mobile_pick_folder');
    if (names) setFiles(names);
  }

  async function importPhoto(name: string, withEdits = false) {
    const sidecar = withEdits ? await open({ multiple: false }) : null;
    if (withEdits && !sidecar) return;
    const path = await invoke<string>('mobile_import_document', { name, uri: single?.uri, sidecar });
    closePicker();
    setBatch({ total: 1, items: [{ index: 0, name, status: 'saved', path }] });
    setRevision((value) => value + 1);
  }

  useEffect(() => {
    if (!selected || virtual || isDevicePath(selected)) return;
    let active = true;
    void invoke<boolean>('mobile_document_status', { path: selected, persist: false })
      .catch(() => false)
      .then((value) => {
        if (active) setLinked(value);
      });
    return () => {
      active = false;
    };
  }, [selected, virtual]);

  async function onPersist() {
    setLinked(await invoke<boolean>('mobile_document_status', { path: selected, persist: true }).catch(() => false));
    setExported(undefined);
  }

  async function exportPair() {
    setImporting(true);
    try {
      const result = await invoke<boolean | null>('mobile_export_pair', { path: selected });
      setExported(result ?? undefined);
    } catch {
      setExported(false);
    } finally {
      setImporting(false);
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
  const originals = useMemo(
    () => localOriginals(combined ?? [], combinedChecksums, unavailable),
    [combined, combinedChecksums, unavailable],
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

  const photo = selected ? thumbnails[selected] : undefined;
  const camera = selected ? device.photos.get(selected) : undefined;
  // Metadata can point at a different asset until the device checksum is known.
  const provisional = selected && camera && !device.checksums[selected] && (device.scanning || camera.original);
  const action = (
    <div className="flex gap-2 text-sm font-medium">
      {device.toggle}
      <button disabled={importing} onClick={() => void pick(pickFolder)} className="gallery-action">
        <FolderOpen size={20} />
        {t('library.splash.openFolder')}
      </button>
      <button
        disabled={importing}
        onClick={() => void pick(pickPhotos)}
        className="gallery-action bg-marker text-canvas active:bg-amber-400"
      >
        <ImagePlus size={20} />
        {t('library.jobs.kinds.import')}
      </button>
    </div>
  );
  const picker = !!(showUploads || batch || (importing && !selected) || files || single);
  return (
    <>
      <div hidden={!picker} className="h-full overflow-y-auto">
        {importError && picker && (
          <p role="alert" className="px-gutter py-2 text-center text-sm text-error">
            {t('mobile.importFailed')}
          </p>
        )}
        {showUploads && uploads ? (
          <UploadList queue={uploads} close={closePicker} />
        ) : batch ? (
          <ImportResults batch={batch} close={closePicker} upload={localTarget && enqueue} />
        ) : importing ? (
          <LoaderCircle className="mx-auto mt-12 animate-spin" />
        ) : files || single ? (
          <div className="flex flex-col gap-2 px-gutter text-sm">
            <button onClick={closePicker} className="min-h-touch self-start text-accent">
              {t('modals.collage.cancel')}
            </button>
            {single ? (
              <>
                <span className="break-all">{single.name}</span>
                <button
                  className="min-h-touch rounded-control bg-control"
                  onClick={() => void pick(() => importPhoto(single.name))}
                >
                  {t('library.jobs.kinds.import')}
                </button>
                <button
                  className="primary-button break-all"
                  onClick={() => void pick(() => importPhoto(single.name, true))}
                >
                  {t('mobile.storage.importPair', { name: single.name })}
                </button>
              </>
            ) : files?.length ? (
              files.map((name) => (
                <button
                  key={name}
                  className="min-h-touch border-b border-control text-start break-all"
                  onClick={() => void pick(() => importPhoto(name))}
                >
                  {name}
                </button>
              ))
            ) : (
              t('library.grid.emptyViews.all')
            )}
          </div>
        ) : null}
      </div>
      <div hidden={picker} className="h-full">
        <ImmichLibrary
          key={timeline?.scope}
          timeline={timeline}
          local={{
            images: combined,
            devices: device.photos,
            checksums: combinedChecksums,
            scanning: deferDownloads,
            unavailable,
            preview,
            cached,
            selected,
            inert: !!selected || merge.isOpen || !!collage || !!copying,
            actions: {
              upload: localTarget && enqueue,
              compose,
            },
            open: openLocal,
            failed: () => setFailed(true),
            toolbar: (
              <>
                {importError && (
                  <p role="alert" className="text-center text-error">
                    {t('mobile.importFailed')}
                  </p>
                )}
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
                <div className="px-gutter pb-2">
                  <h2 className="text-lg font-medium">{t('video.timelapse.photos')}</h2>
                  {action}
                  {timeline && <ArchiveShortcuts open={openCollection} />}
                  {uploads && (
                    <div className="mt-2">
                      <UploadButton queue={uploads} open={() => setShowUploads(true)} />
                    </div>
                  )}
                </div>
                {device.picker}
              </>
            ),
            tile: ({ path }) => {
              const media = device.photos.get(path);
              if (media)
                return (
                  <DeviceTile key={path} photo={media} failed={() => markBroken(path)} open={() => openLocal(path)} />
                );
              const thumbnail = thumbnails[path];
              return (
                <button
                  key={path}
                  data-path={path}
                  aria-label={nameOf(path)}
                  className="relative grid aspect-square w-full grid-cols-1 grid-rows-1 place-items-center overflow-hidden bg-control active:opacity-70"
                  onClick={() => openLocal(path)}
                >
                  {thumbnail ? (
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
                  ) : thumbnail === null ? (
                    <ImageOff />
                  ) : null}
                </button>
              );
            },
            viewer: (navigate, openRemote, remote) =>
              selected &&
              !editing && (
                <LocalViewer
                  key={selected}
                  path={selected}
                  image={images?.find((item) => item.path === selected)}
                  photo={photo}
                  device={camera}
                  offline={!!timeline?.offline}
                  remote={provisional ? undefined : remote}
                  unavailable={unavailable.has(selected) || !combined?.some((image) => image.path === selected)}
                  openRemote={(item) => {
                    onSelect(null);
                    openRemote(item);
                  }}
                  failed={() => markBroken(selected)}
                  close={() => onSelect(null)}
                  navigate={(direction) => {
                    if (!importing) navigate(direction);
                  }}
                >
                  <div className="viewer-actions items-center">
                    {linked === false && (
                      <div role="status" className="text-xs text-muted">
                        {t('mobile.storage.localCopy')}
                        <div dir="ltr" className="break-all">
                          {selected}
                        </div>
                      </div>
                    )}
                    {exported !== undefined && (
                      <p role={exported ? 'status' : 'alert'} className="text-sm">
                        {t(exported ? 'export.status.success' : 'export.status.failed')}
                      </p>
                    )}
                    <div className="bottom-bar flex w-full gap-2 px-2 text-balance leading-tight [overflow-wrap:anywhere]">
                      {!virtual && (
                        <button
                          disabled={importing}
                          className="min-h-touch min-w-0 flex-1 rounded-control px-1"
                          onClick={exportPair}
                        >
                          {t('mobile.storage.exportPair')}
                        </button>
                      )}
                      <button
                        disabled={importing}
                        className="flex min-h-touch min-w-0 flex-1 items-center justify-center gap-2 px-1 font-medium"
                        onClick={() => setEditing(true)}
                      >
                        <SlidersHorizontal size={20} className="shrink-0" />
                        {t('contextMenus.editor.editImage')}
                      </button>
                    </div>
                  </div>
                </LocalViewer>
              ),
          }}
        />
      </div>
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
                setEditing(true);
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
      {selected && editing && (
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
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
}

function LocalViewer({
  path,
  image,
  photo,
  device,
  remote,
  offline,
  unavailable,
  openRemote,
  close,
  navigate,
  failed,
  children,
}: {
  path: string;
  image?: ImageFile;
  photo?: Thumbnail | null;
  device?: DevicePhoto;
  remote?: Photo;
  offline: boolean;
  unavailable: boolean;
  openRemote: (item: Photo) => void;
  close: () => void;
  navigate: (direction: number) => void;
  failed: () => void;
  children: ReactNode;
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
    if (!isDevicePath(path) && photo === undefined)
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
    width: Number(image?.exif?.ExifImageWidth || image?.exif?.PixelXDimension) || null,
    height: Number(image?.exif?.ExifImageHeight || image?.exif?.PixelYDimension) || null,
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
      className="photo-screen z-10 flex overflow-hidden"
    >
      <div className="viewer-area grid place-items-center" {...handlers}>
        {photo || preview ? (
          <img
            className="viewer-image"
            style={imageStyle}
            src={preview ?? convertFileSrc(previewFailed ? photo!.thumbnailPath : photo!.previewPath)}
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
        ) : photo === null || preview === null ? (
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
      {info ? <PhotoInfo photo={facts} close={() => setInfo(false)} /> : !device && !unavailable && children}
    </div>
  );
}
