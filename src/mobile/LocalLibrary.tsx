import { offlineMatches, type CachedMatches } from './gallery';
import { ImmichLibrary, type Timeline } from './ImmichLibrary';
import { closeMergeModal, closeTopModal, openMergeModal, useUIStore } from '@rapidraw/store/useUIStore';
import { MAX_BURST_FRAMES } from '@rapidraw/types/library';
import { useProductivityActions } from '@rapidraw/hooks/useProductivityActions';
import { PhotoInfo, usePhotoGestures } from './ImmichViewer';
import { captureMoment } from '@rapidraw/utils/exif';
import { CheckCircle, ListChecks, Info, ZoomIn, ZoomOut } from 'lucide-react';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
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
const merges = [
  ['hdr', 'contextMenus.editor.mergeHdr', 9],
  ['panorama', 'contextMenus.editor.stitchPanorama', 30],
  ['focusStack', 'contextMenus.merge.focusStack', Infinity],
  ['burstDenoise', 'contextMenus.merge.burstDenoise', MAX_BURST_FRAMES],
  ['longExposure', 'contextMenus.merge.longExposure', MAX_BURST_FRAMES],
] as const;

interface Thumbnail {
  path: string;
  thumbnailPath: string;
  previewPath: string;
}

interface LocalLibraryProps extends Pick<OutputActions, 'localTarget'> {
  active: boolean;
  timeline?: Timeline;
  selected: string | null;
  onSelect: (path: string | null) => void;
}

function nameOf(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}

export default function LocalLibrary({
  active: visible,
  timeline,
  selected,
  onSelect,
  localTarget,
}: LocalLibraryProps) {
  const { t } = useTranslation();
  const [cached, setCached] = useState<CachedMatches>();
  const [checksums, setChecksums] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  const virtual = selected?.includes('?vc=');
  const [images, setImages] = useState<ImageFile[]>();
  const [thumbnails, setThumbnails] = useState<Record<string, Thumbnail | null>>({});
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState(false);

  const [selection, setSelection] = useState<string[]>();
  const [choosing, setChoosing] = useState(false);
  const [collage, setCollage] = useState<{ path: string }[]>();
  const merge = useUIStore((s) => s.mergeModalState);
  const actions = useProductivityActions(async () => setRevision((n) => n + 1));
  useEffect(() => {
    if (!visible || !selection) return;
    const back = (event: Event) => {
      event.preventDefault();
      if (closeTopModal()) return;
      if (merge.isOpen) closeMergeModal();
      else if (collage) setCollage(undefined);
      else if (choosing) setChoosing(false);
      else setSelection(undefined);
    };
    window.addEventListener('mobile-back', back);
    return () => window.removeEventListener('mobile-back', back);
  }, [visible, selection, choosing, merge.isOpen, collage]);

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
    setSelection(undefined);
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
    await invoke('mobile_import_document', { name, uri: single?.uri, sidecar });
    closePicker();
    setRevision((value) => value + 1);
  }

  useEffect(() => {
    if (!selected || virtual) return;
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
    const update = (items: Thumbnail[]) => {
      if (active)
        setThumbnails((previous) => ({ ...previous, ...Object.fromEntries(items.map((item) => [item.path, item])) }));
    };
    const listeners = [
      listen<Thumbnail>('thumbnail-generated', ({ payload }) => update([payload])),
      listen<Thumbnail[]>('thumbnails-cached', ({ payload }) => update(payload)),
      listen<{ path: string }>('thumbnail-generation-error', ({ payload }) => {
        if (active) setThumbnails((previous) => ({ ...previous, [payload.path]: null }));
      }),
    ];
    async function load() {
      const root = await invoke<string>(Invokes.GetOrCreateInternalLibraryRoot);
      const photos = await invoke<ImageFile[]>(Invokes.ListImagesRecursive, { path: root });
      await Promise.all(listeners);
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
      listeners.forEach((listener) => void listener.then((stop) => stop()));
    };
  }, [revision]);

  const scope = timeline?.offline ? timeline.scope : undefined;
  useEffect(() => {
    setCached(undefined);
    if (!images) return;
    let active = true;
    async function scan(paths: string[]) {
      const known: Record<string, string> = {};
      for (let i = 0; active && i < paths.length; i += 32) {
        const scanned = paths.slice(i, i + 32);
        const batch = await invoke<Record<string, string>>('mobile_gallery_checksums', { paths: scanned });
        Object.assign(known, batch);
        if (active) {
          setChecksums((current) => {
            const next = { ...current };
            for (const path of scanned) {
              if (batch[path]) next[path] = batch[path];
              else delete next[path];
            }
            return next;
          });
        }
      }
      if (active && scope && paths.length) {
        const matches = await invoke<string[]>('mobile_gallery_matches', { scope, checksums: Object.values(known) });
        if (active) setCached({ scope, matches: new Set(matches) });
      }
    }
    void scan(images.filter((image) => !image.is_virtual_copy).map((image) => image.path)).catch(() => {
      if (active) setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [images, scope]);

  function openLocal(path: string | null) {
    setLinked(undefined);
    setExported(undefined);
    onSelect(path);
  }

  const photo = selected ? thumbnails[selected] : undefined;
  const action = (
    <div className="flex flex-wrap items-center justify-center gap-2 text-sm font-medium">
      {uploads && <UploadButton queue={uploads} open={() => setShowUploads(true)} />}
      {!!images?.length && (
        <button
          aria-label={t('library.header.selectItems')}
          onClick={() => setSelection([])}
          className="icon-button bg-control text-accent"
        >
          <ListChecks />
        </button>
      )}
      <button
        disabled={importing}
        onClick={() => void pick(pickFolder)}
        className="flex min-h-touch items-center gap-2 rounded-control bg-control px-gutter text-accent"
      >
        <FolderOpen size={20} />
        {t('library.splash.openFolder')}
      </button>
      <button disabled={importing} onClick={() => void pick(pickPhotos)} className="primary-button">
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
            images,
            checksums,
            cached: offlineMatches(timeline, cached),
            selected,
            selecting: !!selection,
            inert: !!selected || choosing,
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
                {selection ? (
                  <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-canvas px-gutter pb-2 text-sm">
                    <button className="min-h-touch" onClick={() => setSelection(undefined)}>
                      {t('library.header.cancel')}
                    </button>
                    {localTarget && (
                      <button
                        className="min-h-touch text-accent disabled:opacity-40"
                        disabled={!selection.length || selection.some((path) => path.includes('?vc='))}
                        onClick={() => enqueue(selection)}
                      >
                        {t('mobile.localUpload.originals')} · {selection.length}
                      </button>
                    )}
                    <button
                      className="min-h-touch text-accent disabled:opacity-40"
                      disabled={!selection.length}
                      onClick={() => setChoosing(true)}
                    >
                      {t('contextMenus.merge.title')} · {selection.length}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-gutter pb-4">
                    <h2 className="text-xl font-medium">{t('video.timelapse.photos')}</h2>
                    {action}
                  </div>
                )}
              </>
            ),
            tile: ({ path }) => {
              const thumbnail = thumbnails[path];
              return (
                <button
                  key={path}
                  data-path={path}
                  aria-label={nameOf(path)}
                  aria-pressed={selection?.includes(path)}
                  className="relative grid aspect-square w-full grid-cols-1 grid-rows-1 place-items-center overflow-hidden bg-control active:opacity-70"
                  onClick={() => {
                    if (selection) {
                      setSelection(
                        selection.includes(path) ? selection.filter((item) => item !== path) : [...selection, path],
                      );
                      return;
                    }
                    openLocal(path);
                  }}
                >
                  {selection?.includes(path) && (
                    <CheckCircle className="absolute end-2 top-2 rounded-full bg-canvas text-accent" />
                  )}
                  {thumbnail ? (
                    <img
                      src={convertFileSrc(thumbnail.thumbnailPath)}
                      onError={() => setThumbnails((previous) => ({ ...previous, [path]: null }))}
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
            viewer: (navigate) =>
              selected &&
              !editing && (
                <LocalViewer
                  key={selected}
                  path={selected}
                  image={images?.find((item) => item.path === selected)}
                  photo={photo}
                  failed={() => setThumbnails((previous) => ({ ...previous, [selected]: null }))}
                  close={() => onSelect(null)}
                  navigate={(direction) => {
                    if (!importing) navigate(direction);
                  }}
                >
                  <div className="absolute inset-x-0 bottom-0 flex max-h-[60%] flex-col items-center overflow-y-auto bg-gradient-to-t from-black via-black/80 to-transparent px-gutter pb-4 pt-8 text-center">
                    {linked === false && (
                      <div role="status" className="text-xs text-zinc-300">
                        {t('mobile.storage.localCopy')}
                        <div dir="ltr" className="break-all">
                          {selected}
                        </div>
                      </div>
                    )}
                    {exported !== undefined && (
                      <p role="status" className="text-sm">
                        {t(exported ? 'export.status.success' : 'export.status.failed')}
                      </p>
                    )}
                    <div className="flex flex-wrap justify-center gap-2 pt-2">
                      {!virtual && (
                        <button
                          disabled={importing}
                          className="min-h-touch rounded-control bg-sheet/90 px-gutter text-sm"
                          onClick={exportPair}
                        >
                          {t('mobile.storage.exportPair')}
                        </button>
                      )}
                      <button
                        disabled={importing}
                        className="flex min-h-touch items-center gap-2 rounded-control bg-sheet/90 px-5 font-medium text-accent active:bg-control"
                        onClick={() => setEditing(true)}
                      >
                        <SlidersHorizontal size={20} />
                        {t('contextMenus.editor.editImage')}
                      </button>
                    </div>
                  </div>
                </LocalViewer>
              ),
          }}
        />
      </div>
      {choosing && selection && (
        <div className="fixed inset-0 z-20 flex items-end justify-center bg-black/70">
          <section
            role="dialog"
            aria-modal="true"
            aria-label={t('contextMenus.merge.title')}
            inert={merge.isOpen || !!collage}
            className="flex max-h-[90%] w-full max-w-xl flex-col overflow-y-auto rounded-t-sheet bg-sheet p-4 text-sm [&>button]:min-h-touch [&>button]:disabled:opacity-40"
          >
            {merges.map(([kind, label, max]) => (
              <button
                key={kind}
                disabled={selection.length < 2 || selection.length > max}
                onClick={() => openMergeModal(kind, selection)}
              >
                {t(label)}
              </button>
            ))}
            <button disabled={selection.length > 9} onClick={() => setCollage(selection.map((path) => ({ path })))}>
              {t('contextMenus.thumbnail.collage', { count: selection.length })}
            </button>
            <button className="text-accent" onClick={() => setChoosing(false)}>
              {t('library.header.cancel')}
            </button>
          </section>
        </div>
      )}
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
              setChoosing(false);
              setSelection(undefined);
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
  close,
  navigate,
  failed,
  children,
}: {
  path: string;
  image?: ImageFile;
  photo?: Thumbnail | null;
  close: () => void;
  navigate: (direction: number) => void;
  failed: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [info, setInfo] = useState(false);
  const { date, time } = captureMoment(image?.exif);
  const facts = {
    originalFileName: nameOf(path),
    width: Number(image?.exif?.ExifImageWidth || image?.exif?.PixelXDimension) || null,
    height: Number(image?.exif?.ExifImageHeight || image?.exif?.PixelYDimension) || null,
    fileCreatedAt: date && time ? date + 'T' + time : null,
  };
  const { handlers, imageRatio, transform, zoomed, toggleZoom } = usePhotoGestures(facts, (x, y) => {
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
      className="fixed inset-0 z-10 overflow-hidden bg-black"
    >
      <div className="absolute inset-0 grid touch-none place-items-center select-none" {...handlers}>
        {photo ? (
          <img
            className="pointer-events-none absolute inset-0 size-full object-contain"
            style={{ transform }}
            src={convertFileSrc(photo.previewPath)}
            alt={facts.originalFileName}
            onLoad={({ currentTarget }) => {
              imageRatio.current = currentTarget.naturalWidth / currentTarget.naturalHeight;
            }}
            onError={failed}
          />
        ) : photo === null ? (
          <p role="alert">{t('mobile.openFailed')}</p>
        ) : (
          <LoaderCircle className="animate-spin" />
        )}
      </div>
      <div className="absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/80 to-transparent p-2 pb-6">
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
      {info ? <PhotoInfo photo={facts} close={() => setInfo(false)} /> : children}
    </div>
  );
}
