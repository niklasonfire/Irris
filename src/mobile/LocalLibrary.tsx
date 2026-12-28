import { closeMergeModal, closeTopModal, openMergeModal, useUIStore } from '@rapidraw/store/useUIStore';
import { MAX_BURST_FRAMES } from '@rapidraw/types/library';
import { useProductivityActions } from '@rapidraw/hooks/useProductivityActions';
import { PhotoInfo, usePhotoGestures } from './ImmichViewer';
import { captureMoment } from '@rapidraw/utils/exif';
import { CheckCircle, ListChecks, Info, ZoomIn, ZoomOut } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from 'react-i18next';
import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen, ImagePlus, ArrowLeft, ImageOff, Images, LoaderCircle, SlidersHorizontal } from 'lucide-react';
import { Invokes } from '@rapidraw/types/invokes';
import type { ImageFile } from '@rapidraw/types/library';
import type { OutputActions } from './MobileExport';
import MobileEditor from './MobileEditor';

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
  selected: string | null;
  onSelect: (path: string | null) => void;
}

function nameOf(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}

export default function LocalLibrary({ active: visible, selected, onSelect, localTarget }: LocalLibraryProps) {
  const { t } = useTranslation();
  const grid = useRef<HTMLDivElement>(null);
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

  const [files, setFiles] = useState<string[]>();
  const [single, setSingle] = useState<{ name: string; uri: string }>();
  const [linked, setLinked] = useState<boolean>();
  const [exported, setExported] = useState<boolean>();

  function closePicker() {
    setFiles(undefined);
    setSingle(undefined);
    setImportError(false);
  }

  useEffect(() => {
    if (!files && !single) return;
    function back(event: Event) {
      event.preventDefault();
      closePicker();
    }
    window.addEventListener('mobile-back', back);
    return () => window.removeEventListener('mobile-back', back);
  }, [files, single]);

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

  async function pickPhoto() {
    const uri = await open({ multiple: false });
    if (uri) setSingle({ name: await invoke<string>('resolve_android_content_uri_name', { uriStr: uri }), uri });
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

  useEffect(() => {
    if (!grid.current || !images) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const paths = entries
          .filter((entry) => entry.isIntersecting)
          .map((entry) => entry.target.getAttribute('data-path')!);
        if (paths.length) void invoke('update_thumbnail_queue', { paths }).catch(() => setFailed(true));
      },
      { root: grid.current, rootMargin: '200px' },
    );
    grid.current.querySelectorAll('[data-path]').forEach((button) => observer.observe(button));
    return () => observer.disconnect();
  }, [images, importing, files, single]);

  useEffect(() => {
    if (selected) {
      grid.current
        ?.querySelector<HTMLButtonElement>(`[data-path="${CSS.escape(selected)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  }, [selected]);

  const photo = selected ? thumbnails[selected] : undefined;
  const action = (
    <div className="flex flex-wrap items-center justify-center gap-2 text-sm font-medium">
      {!!images?.length && (
        <button
          aria-label={t('library.header.selectItems')}
          onClick={() => setSelection([])}
          className="grid size-12 place-items-center rounded-full bg-zinc-800 text-amber-200"
        >
          <ListChecks />
        </button>
      )}
      <button
        disabled={importing}
        onClick={() => void pick(pickFolder)}
        className="flex min-h-12 items-center gap-2 rounded-full bg-zinc-800 px-4 text-amber-200"
      >
        <FolderOpen size={20} />
        {t('library.splash.openFolder')}
      </button>
      <button
        disabled={importing}
        onClick={() => void pick(pickPhoto)}
        className="flex min-h-12 items-center gap-2 rounded-full bg-amber-300 px-4 text-zinc-950"
      >
        <ImagePlus size={20} />
        {t('library.jobs.kinds.import')}
      </button>
    </div>
  );
  return (
    <>
      <div ref={grid} className="h-full overflow-y-auto" inert={!!selected || choosing}>
        {importError && (
          <p role="alert" className="px-4 py-2 text-center text-sm text-red-300">
            {t('mobile.importFailed')}
          </p>
        )}
        {importing ? (
          <LoaderCircle className="mx-auto mt-12 animate-spin" />
        ) : files || single ? (
          <div className="flex flex-col gap-2 px-4 text-sm">
            <button onClick={closePicker} className="min-h-12 self-start text-amber-200">
              {t('modals.collage.cancel')}
            </button>
            {single ? (
              <>
                <span className="break-all">{single.name}</span>
                <button
                  className="min-h-12 rounded-xl bg-zinc-800"
                  onClick={() => void pick(() => importPhoto(single.name))}
                >
                  {t('library.jobs.kinds.import')}
                </button>
                <button
                  className="min-h-12 break-all rounded-xl bg-amber-300 px-3 text-zinc-950"
                  onClick={() => void pick(() => importPhoto(single.name, true))}
                >
                  {t('mobile.storage.importPair', { name: single.name })}
                </button>
              </>
            ) : files?.length ? (
              files.map((name) => (
                <button
                  key={name}
                  className="min-h-12 border-b border-zinc-800 text-start break-all"
                  onClick={() => void pick(() => importPhoto(name))}
                >
                  {name}
                </button>
              ))
            ) : (
              t('library.grid.emptyViews.all')
            )}
          </div>
        ) : failed ? (
          <div role="alert" className="flex flex-col items-center gap-4 p-6 text-center">
            {t('mobile.libraryFailed')}
            <button
              className="min-h-12 px-4 text-amber-200"
              onClick={() => {
                setFailed(false);
                setRevision((value) => value + 1);
              }}
            >
              {t('ui.errors.retry')}
            </button>
          </div>
        ) : !images ? (
          <LoaderCircle className="mx-auto mt-12 animate-spin" />
        ) : images.length === 0 ? (
          <div className="flex min-h-full flex-col items-center justify-center gap-5 p-6 text-center text-zinc-300">
            <Images size={60} strokeWidth={1.2} className="text-amber-200" />
            {t('library.grid.emptyViews.all')}
            {action}
          </div>
        ) : (
          <>
            {selection ? (
              <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 bg-[#101113] px-4 pb-2 text-sm">
                <button className="min-h-12" onClick={() => setSelection(undefined)}>
                  {t('library.header.cancel')}
                </button>
                <button
                  className="min-h-12 text-amber-200 disabled:opacity-40"
                  disabled={!selection.length}
                  onClick={() => setChoosing(true)}
                >
                  {t('contextMenus.merge.title')} · {selection.length}
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-4">
                <h2 className="text-xl font-medium">
                  {t('mobile.local')} <span className="text-sm text-zinc-400">{images.length}</span>
                </h2>
                {action}
              </div>
            )}
            <div className="grid grid-cols-3 gap-0.5 sm:grid-cols-5 lg:grid-cols-7">
              {images.map(({ path }) => {
                const thumbnail = thumbnails[path];
                return (
                  <button
                    key={path}
                    data-path={path}
                    aria-label={nameOf(path)}
                    aria-pressed={selection?.includes(path)}
                    className="relative grid aspect-square w-full grid-cols-1 grid-rows-1 place-items-center overflow-hidden bg-zinc-800 active:opacity-70"
                    onClick={() => {
                      if (selection) {
                        setSelection(
                          selection.includes(path) ? selection.filter((item) => item !== path) : [...selection, path],
                        );
                        return;
                      }
                      setLinked(undefined);
                      setExported(undefined);
                      onSelect(path);
                    }}
                  >
                    {selection?.includes(path) && (
                      <CheckCircle className="absolute end-2 top-2 rounded-full bg-zinc-950 text-amber-200" />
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
              })}
            </div>
          </>
        )}
      </div>
      {choosing && selection && (
        <div className="fixed inset-0 z-20 flex items-end justify-center bg-black/70">
          <section
            role="dialog"
            aria-modal="true"
            aria-label={t('contextMenus.merge.title')}
            inert={merge.isOpen || !!collage}
            className="flex max-h-[90%] w-full max-w-xl flex-col overflow-y-auto rounded-t-3xl bg-zinc-900 p-4 text-sm [&>button]:min-h-12 [&>button]:disabled:opacity-40"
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
            <button className="text-amber-200" onClick={() => setChoosing(false)}>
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
      {selected && editing ? (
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
      ) : (
        selected && (
          <LocalViewer
            key={selected}
            path={selected}
            image={images?.find((item) => item.path === selected)}
            photo={photo}
            failed={() => setThumbnails((previous) => ({ ...previous, [selected]: null }))}
            close={() => onSelect(null)}
            navigate={(direction) => {
              if (!images || importing) return;
              const index = images.findIndex((item) => item.path === selected);
              const next = index >= 0 && images[index + direction];
              if (!next) return;
              setLinked(undefined);
              setExported(undefined);
              onSelect(next.path);
            }}
          >
            <div className="absolute inset-x-0 bottom-0 flex max-h-[60%] flex-col items-center overflow-y-auto bg-gradient-to-t from-black via-black/80 to-transparent px-4 pb-4 pt-8 text-center">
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
                    className="min-h-12 rounded-full bg-zinc-900/90 px-4 text-sm"
                    onClick={exportPair}
                  >
                    {t('mobile.storage.exportPair')}
                  </button>
                )}
                <button
                  disabled={importing}
                  className="flex min-h-12 items-center gap-2 rounded-full bg-zinc-900/90 px-5 font-medium text-amber-200 active:bg-zinc-700"
                  onClick={() => setEditing(true)}
                >
                  <SlidersHorizontal size={20} />
                  {t('contextMenus.editor.editImage')}
                </button>
              </div>
            </div>
          </LocalViewer>
        )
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
  const button = 'grid size-12 shrink-0 place-items-center rounded-full active:bg-white/20';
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
