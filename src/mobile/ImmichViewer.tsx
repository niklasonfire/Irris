import { useOriginalDownload } from './originalDownload';
import type { SelectionTools } from './SelectionTools';
import type { ImageFile } from '@rapidraw/types/library';
import { captureMoment } from '@rapidraw/utils/exif';
import { LocalOriginals, EditPreviews, rememberVersion, shareDeviceEdit } from './recentEdits';
import { useRemovedPhoto } from './ImmichArchive';
import { isDevicePath, useDeviceImage, type DevicePhoto } from './DeviceAlbums';
import { MatchInfo } from './MatchInfo';
import { browse, type Series } from './viewerSeries';
import { actionTarget, displayLocal, type GalleryItem } from './gallery';
import { v4 as uuid } from 'uuid';
import { formatBytes } from '@rapidraw/utils/formatBytes';
import { Thumbnail, acquireThumbnail, placeholder, type Photo } from './ImmichThumbnail';
import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core';
import ImmichConflict, { syncError } from './ImmichConflict';
import MobileEditor from './MobileEditor';
import { fitPreview, fitView, limitPreviewPan, setPreviewAspect } from './editorPreview';
import { isRating, useRatings } from './useRatings';
import type { Review } from './ImmichRating';
import { ImmichActions, type PinStatus } from './ImmichActions';
import {
  Layers,
  ArrowLeft,
  LoaderCircle,
  SlidersHorizontal,
  Info,
  X,
  Cloud,
  Smartphone,
  ChevronRight,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  useEffectEvent,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
} from 'react';
import { useTranslation } from 'react-i18next';

export interface Saved {
  checksums?: string[];
  cover: Photo;
  members: string[];
}

interface Snapshot {
  sourceId: string;
  snapshotId: string;
  outputId: string | null;
  fingerprint: string;
  link: string | null;
  name: string;
}
interface Stack {
  photos: Photo[];
  snapshots: Snapshot[];
}
export interface LocalPreview {
  editUrl?: string;
  path: string;
  thumbnailPath?: string;
  previewPath?: string;
  device?: DevicePhoto;
}

export interface LocalVisit {
  path: string;
  device?: DevicePhoto;
  file?: ImageFile;
  checkingAccess: boolean;
  provisional: boolean;
  unavailable: boolean;
  notice?: ReactNode;
  editor?: ReactNode;
  edit: () => void;
  busy: boolean;
  exportPair?: () => void;
  close: () => void;
}

const noTargets: Photo[] = [];

// A presentation for the viewer and filmstrip. Only a separate, resolved
// Immich target can be passed to a write or an Immich image request.
function localPhoto(path: string, device?: DevicePhoto, file?: ImageFile): Photo {
  const { date, time } = captureMoment(file?.exif);
  return {
    id: path,
    version: device?.version ?? String(file?.modified ?? ''),
    originalFileName: device?.name ?? path.slice(path.lastIndexOf('/') + 1),
    width: device?.width || Number(file?.exif?.ExifImageWidth || file?.exif?.PixelXDimension) || null,
    height: device?.height || Number(file?.exif?.ExifImageHeight || file?.exif?.PixelYDimension) || null,
    fileCreatedAt: device ? new Date(device.modified * 1000).toISOString() : date && time ? date + 'T' + time : null,
    thumbhash: null,
  };
}

interface ViewerProps {
  items: GalleryItem[];
  grid: React.RefObject<HTMLDivElement | null>;
  page?: Photo[];
  loadNext: () => void;
  openLocal?: (path: string | null) => void;
  editPreviews?: ReadonlyMap<string, string>;
  reveal: (id: string) => void;
  albumId?: string;
  visit?: LocalVisit;
  tools?: SelectionTools;
  offline?: boolean;
  localPreview?: (photo: Photo | string) => LocalPreview | undefined;
  stacks: Map<string, Saved>;
  onSaved: (saved: Saved) => void;
  scope: string;
  children: (open: (photo?: Photo, stack?: boolean) => void, viewing: boolean) => ReactNode;
}

export function ImmichViewer({
  items,
  grid,
  page,
  loadNext,
  openLocal,
  editPreviews,
  reveal,
  albumId,
  visit,
  tools,
  offline,
  stacks,
  scope,
  children,
  onSaved,
  localPreview,
}: ViewerProps) {
  const [savedFrame, setSavedFrame] = useState<{ photo: Photo; blob: Blob }>();
  const [autoStack, setAutoStack] = useState(false);
  const [selected, setSelected] = useState<Photo>();
  const [stack, setStack] = useState<Stack>();
  const [member, setMember] = useState<Photo>();
  const path = visit?.path;
  const current = path ?? (selected && (stacks.get(selected.id)?.cover.id ?? selected.id));
  const history = useRef<{ series: Series; page?: Photo[]; top: number; browsed: boolean; id: string }>(undefined);
  const old = history.current;
  const order = current ? browse(old?.series, items, current, page !== old?.page ? page : undefined) : undefined;
  const item = !stack && order ? order.items[order.index] : undefined;
  function adjacent(step: number) {
    return order && order.index >= 0 ? order.items[order.index + step] : undefined;
  }
  const local = useMemo(
    () => (path ? localPhoto(path, visit?.device, visit?.file) : undefined),
    [path, visit?.device, visit?.file],
  );
  const match = !visit?.provisional && item ? actionTarget(item) : undefined;
  const [last, setLast] = useState<{ path: string; photo: Photo }>();
  if (last && last.path !== path) setLast(undefined);
  else if (path && match && last?.photo !== match) setLast({ path, photo: match });
  const target =
    member ??
    match ??
    (!item && selected ? selected : undefined) ??
    (!item && visit?.unavailable && last?.path === path ? last?.photo : undefined);
  const photo = target ?? selected ?? local;
  if (savedFrame && savedFrame.photo !== photo) setSavedFrame(undefined);
  const cover = (selected ?? target) && stacks.get((selected ?? target)!.id)?.cover;
  const memberIndex = stack?.photos.findIndex((item) => item.id === photo?.id) ?? -1;
  function previewFor(item: GalleryItem | undefined, remote?: Photo) {
    const editUrl = item && editPreviews?.get(item.key);
    if (editUrl) return { path: item.key, editUrl };
    const source = (item && displayLocal(item)?.path) ?? remote;
    return source ? localPreview?.(source) : undefined;
  }
  function select(item?: Photo, auto = false) {
    setAutoStack(auto);
    setMember(undefined);
    setStack(undefined);
    setSelected(item);
  }
  function choose(next?: GalleryItem) {
    const image = next && displayLocal(next);
    openLocal?.(image?.path ?? null);
    select(image ? undefined : next?.remote);
  }
  useLayoutEffect(() => {
    const previous = history.current;
    if (!order || !current) {
      if (previous && grid.current) {
        if (previous.browsed) reveal(previous.series.items[previous.series.index]?.key ?? previous.id);
        else grid.current.scrollTop = previous.top;
      }
      history.current = undefined;
      return;
    }
    const browsed = !!previous && (previous.browsed || previous.id !== current);
    history.current = { series: order, id: current, top: previous?.top ?? grid.current?.scrollTop ?? 0, page, browsed };
    if (browsed && item) reveal(item.key);
    if (
      previous &&
      order.index < 0 &&
      previous.series.copies.includes(current) &&
      !visit?.unavailable &&
      !visit?.editor &&
      !savedFrame
    )
      choose(order.replacement);
  });
  const nearEnd = !!order && order.index >= 0 && order.index + 3 >= order.items.length;
  useEffect(() => {
    if (nearEnd) loadNext();
  }, [nearEnd, loadNext]);
  useRemovedPhoto(target, () => {
    if (!stack && item && displayLocal(item)) return;
    choose(adjacent(1) ?? adjacent(-1));
  });
  const strip = order?.items.slice(Math.max(0, order.index - 8), order.index + 9) ?? [];
  const series = strip.flatMap((entry) => {
    const file = displayLocal(entry);
    if (!file) return entry.remote ?? [];
    const preview = previewFor(entry);
    return localPhoto(file.path, preview?.device, file);
  });
  return (
    <>
      {children(select, !!photo)}
      {photo && (
        <ViewerSession
          key={scope}
          series={stack?.photos ?? series}
          current={stack ? member?.id : item && (displayLocal(item)?.path ?? item.remote?.id)}
          thumbnail={(photo) => {
            const entry = stack
              ? undefined
              : strip.find((item) => displayLocal(item)?.path === photo.id || item.remote?.id === photo.id);
            return <MemberThumbnail scope={scope} photo={photo} local={previewFor(entry, photo)} offline={offline} />;
          }}
          choose={(item) => {
            if (stack) return setMember(item);
            const next = strip.find((i) => displayLocal(i)?.path === item.id || i.remote?.id === item.id);
            if (next) choose(next);
          }}
          albumId={albumId}
          scope={scope}
          offline={offline}
          photo={photo}
          identity={member?.id ?? path ?? selected?.id}
          target={target}
          visit={stack ? undefined : visit}
          item={item}
          tools={tools}
          savedFrame={savedFrame?.blob}
          releaseFrame={() => setSavedFrame(undefined)}
          candidate={
            visit && !stack
              ? { path: visit.path, ...localPreview?.(visit.path), editUrl: editPreviews?.get(visit.path) }
              : previewFor(item, photo)
          }
          localPreview={localPreview}
          autoStack={autoStack && !stack}
          stack={stack}
          onStack={
            cover
              ? (next) => {
                  setStack(next);
                  setMember(next.photos.find((p) => p.id === cover.id) ?? next.photos[0]);
                }
              : undefined
          }
          selectMember={setMember}
          onSaved={(saved, blob) => {
            setSavedFrame({ photo: saved.cover, blob });
            onSaved(saved);
            select(saved.cover);
          }}
          navigate={(step) => {
            if (!stack && !visit?.busy) {
              const next = adjacent(step);
              if (next) choose(next);
              return;
            }
            const next = stack && memberIndex >= 0 && stack.photos[memberIndex + step];
            if (next) setMember(next);
          }}
          close={() => {
            if (!stack) visit?.close();
            select(stack && !visit ? cover : undefined);
          }}
        />
      )}
      {current &&
        (!autoStack || stack) &&
        [-1, 1].map((step) => {
          const item = !stack ? adjacent(step) : undefined;
          const neighbor = stack ? stack.photos[memberIndex + step] : item?.remote;
          const local = previewFor(item, neighbor);
          if (!local && !neighbor) return null;
          return <WarmPreview key={step} photo={neighbor} local={local} scope={scope} offline={offline} />;
        })}
    </>
  );
}

function WarmPreview({
  photo,
  local,
  scope,
  offline,
}: {
  photo?: Photo;
  local?: LocalPreview;
  scope: string;
  offline?: boolean;
}) {
  const isLocal = !!local;
  const path = local?.previewPath || local?.editUrl ? undefined : local?.path;
  const device = !!local?.device;
  const { id, version } = local?.device ?? photo ?? {};
  useEffect(() => {
    if (isLocal && !device) {
      if (!path) return;
      const frame = requestAnimationFrame(() => {
        void invoke('update_thumbnail_queue', { paths: [path] }).catch(() => {});
      });
      return () => cancelAnimationFrame(frame);
    }
    if (!id || version === undefined) return;
    return acquireThumbnail(
      { scope: device ? '' : scope, assetId: id, version, preview: true, device, offline },
      'neighbor',
    ).release;
  }, [scope, id, version, offline, device, path, isLocal]);
  return null;
}

function useImage(
  scope: string,
  photo: Pick<Photo, 'id' | 'version'> | undefined,
  preview: boolean,
  offline?: boolean,
  source: 'device' | 'saved' | 'cloud' = 'cloud',
  retry = 0,
) {
  const { id, version } = photo ?? {};
  const [src, setSrc] = useState<string | null>();
  useEffect(() => {
    if (!id || version === undefined) return;
    let refresh = retry > 0;
    const load = () =>
      acquireThumbnail({ scope, assetId: id, version, preview, offline, refresh, device: source === 'device' });
    let request = load();
    let timer: number | undefined;
    let attempt = 0;
    let active = true;
    let url: string | undefined;
    function stop() {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      clearTimeout(deadline);
      request.release?.();
      if (url) URL.revokeObjectURL(url);
    }
    const deadline =
      source === 'saved'
        ? window.setTimeout(() => {
            stop();
            setSrc(null);
          }, 7500)
        : undefined;
    async function display() {
      const blob = await request.promise;
      if (!active) return;
      if (blob) url = URL.createObjectURL(blob);
      if (source === 'saved' && url) {
        const image = new Image();
        image.src = url;
        try {
          await image.decode();
        } catch {
          if (!active) return;
          URL.revokeObjectURL(url);
          url = undefined;
          refresh = true;
        }
      }
      if (!active) return;
      if (!url && source === 'saved' && attempt < 4) {
        timer = window.setTimeout(
          () => {
            request = load();
            void display();
          },
          300 * 2 ** attempt++,
        );
        return;
      }
      clearTimeout(deadline);
      setSrc(url ?? null);
    }
    void display();
    return stop;
  }, [scope, id, version, preview, source, offline, retry]);
  return id ? src : undefined;
}

export function useDevicePreview(photo?: DevicePhoto) {
  return useImage('', photo, true, undefined, 'device');
}

// A new URL (e.g. after reconnecting) needs its own decode result.
function useDecodedImage(src: string | null | undefined) {
  const [result, setResult] = useState<{ src: string; ready: boolean }>();
  return {
    ready: !!src && result?.src === src && result.ready,
    failed: src === null || (!!src && result?.src === src && !result.ready),
    onLoad: () => src && setResult({ src, ready: true }),
    onError: () => src && setResult({ src, ready: false }),
  };
}

interface PhotoViewProps {
  identity?: string;
  visit?: LocalVisit;
  target?: Photo;
  item?: GalleryItem;
  tools?: SelectionTools;
  albumId?: string;
  offline?: boolean;
  candidate?: LocalPreview;
  localPreview?: ViewerProps['localPreview'];
  autoStack: boolean;
  stack?: Stack;
  onStack?: (stack: Stack) => void;
  selectMember: (photo: Photo) => void;
  savedFrame?: Blob;
  releaseFrame: () => void;
  onSaved: (saved: Saved, frame: Blob) => void;
  scope: string;
  photo: Photo;
  navigate: (step: number) => void;
  close: () => void;
}

// Keep the visible photo mounted while its successor decodes. Only the
// requested photo owns navigation, even if several swipes outrun the loader.
function ViewerSession({
  series,
  choose,
  current,
  thumbnail,
  ...props
}: PhotoViewProps & {
  series: Photo[];
  choose: (photo: Photo) => void;
  current?: string;
  thumbnail: (photo: Photo) => ReactNode;
}) {
  const [active, setActive] = useState(false);
  const [auto, setAuto] = useState(true);
  const { photo, offline, scope } = props;
  const photos = useMemo(() => (props.target ? [props.target] : noTargets), [props.target]);
  const rating = useRatings(scope, photos, !!offline);
  const next = useRef(props.navigate);
  // A membership update can remove the expected successor while a rating
  // is pending. Resolve the next slot at acknowledgement time.
  useLayoutEffect(() => {
    next.current = props.navigate;
  });
  const key = props.identity ?? photo.id;
  const [shown, setShown] = useState<{ key: string; props: PhotoViewProps; review: Review }>();
  const previous = shown && shown.key !== key && !props.savedFrame ? shown : undefined;
  // On reversal the same photo is still on screen. Prefer its last confirmed
  // rating to the timeline, which can predate an edit made in this session.
  const cachedRating = shown?.key === key ? shown.review.rating.value : photo.rating;
  const navigate = props.navigate;
  const review = {
    active,
    auto,
    // The timeline can supply a visual hint, never permission to write.
    rating: rating.reading && isRating(cachedRating) ? { ...rating, value: cachedRating } : rating,
    choose,
    scope,
    offline,
    toggle: () => setActive(!active),
    toggleAuto: () => setAuto(!auto),
    advance: () => next.current(1),
    current: current ?? photo.id,
    thumbnail,
    strip: series.length ? series : [photo],
  };
  return (
    <>
      {previous && (
        <PhotoView
          key={previous.key}
          {...previous.props}
          review={{
            ...previous.review,
            active,
            advance: undefined,
            rating: { ...previous.review.rating, last: rating.last && previous.review.rating.last },
          }}
          navigate={navigate}
          close={props.close}
          phase="leaving"
        />
      )}
      <PhotoView
        key={key}
        {...props}
        navigate={navigate}
        review={review}
        phase={previous ? 'waiting' : 'visible'}
        reveal={() => setShown({ key, props, review })}
      />
    </>
  );
}

const button = 'icon-button';

function PhotoLoadingIndicator() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 350);
    return () => clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <LoaderCircle
      className="shrink-0 animate-spin text-accent transition-opacity duration-200 ease-in motion-reduce:animate-none starting:opacity-0"
      size={18}
    />
  );
}

function PhotoInfo({
  item,
  scope,
  photo,
  name,
  local,
  preview,
  versions,
  close,
}: {
  item?: GalleryItem;
  scope: string;
  photo: Photo;
  name: string;
  local: boolean;
  preview?: string | null;
  versions?: () => void;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const date = photo.fileCreatedAt ? new Date(photo.fileCreatedAt) : null;
  const Source = local ? Smartphone : Cloud;
  const start = useRef<number | undefined>(undefined);
  return (
    <section className="photo-screen absolute z-10 flex overflow-hidden text-start [overflow-wrap:anywhere]">
      <div className="screen-header">
        <button className={button} onClick={close} aria-label={t('modals.culling.close')}>
          <ArrowLeft className="rtl:rotate-180" />
        </button>
        <h2>{t('mobile.photoInfo.title')}</h2>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          className="relative touch-none"
          onPointerDown={(e) => {
            start.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerUp={(e) => {
            if (start.current !== undefined && e.clientY - start.current > 48) close();
            start.current = undefined;
          }}
        >
          {preview && <img className="max-h-[45dvh] w-full object-cover aspect-[1.85]" src={preview} alt="" />}
          <div className="absolute inset-x-4 bottom-3">
            <span className="rounded bg-black/75 px-2 py-1 text-sm font-medium">{name}</span>
          </div>
        </div>
        <div className="mx-auto max-w-xl px-gutter">
          <MatchInfo item={item} scope={scope} />
          <div className="flex items-center gap-3 border-b border-line py-4">
            <Source className="shrink-0" size={22} />
            <div>
              {t(local ? 'mobile.photoInfo.device' : 'mobile.photoInfo.cloud')}
              <div className="text-sm text-muted">
                {name}
                {!!photo.width && !!photo.height && ' · ' + photo.width + ' × ' + photo.height}
              </div>
              {date && Number.isFinite(date.getTime()) && (
                <div className="text-sm text-muted">
                  {date.toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })}
                </div>
              )}
            </div>
          </div>
          {versions && (
            <button className="flex min-h-touch w-full items-center gap-3 text-start" onClick={versions}>
              <Layers size={22} />
              {t('mobile.versions.stack')}
              <ChevronRight className="ms-auto" size={18} />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

export function usePhotoGestures(photo: Pick<Photo, 'width' | 'height'>, swipe: (x: number, y: number) => void) {
  const area = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, PointerEvent>());
  const start = useRef<PointerEvent | null>(null);
  const tap = useRef<PointerEvent | null>(null);
  const pressed = useRef<PointerEvent | null>(null);
  const [view, setView] = useState(fitView);
  const imageRatio = useRef(photo.width && photo.height ? photo.width / photo.height : 0);
  useLayoutEffect(() => {
    const target = area.current!;
    let previous: DOMRect | undefined;
    const resize = new ResizeObserver(() => {
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const before = previous;
      previous = rect;
      if (!before || (before.width === rect.width && before.height === rect.height)) return;
      pointers.current.clear();
      start.current = pressed.current = tap.current = null;
      const ratio = imageRatio.current || rect.width / rect.height;
      const old = fitPreview(before, ratio);
      const next = fitPreview(rect, ratio);
      setView((current) =>
        current.scale === 1
          ? current
          : limitPreviewPan(rect, next, {
              x: (current.x * next.width) / old.width,
              y: (current.y * next.height) / old.height,
              scale: current.scale,
            }),
      );
    });
    resize.observe(target);
    return () => resize.disconnect();
  }, []);
  function down(event: PointerEvent) {
    if (event.target instanceof Element && event.target.closest('button')) return;
    area.current!.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, event);
    pressed.current = pointers.current.size === 1 ? event : null;
    start.current = view.scale === 1 ? pressed.current : null;
  }

  function geometry() {
    const rect = area.current!.getBoundingClientRect();
    return { rect, image: fitPreview(rect, imageRatio.current || rect.width / rect.height) };
  }

  function move(event: PointerEvent) {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    pointers.current.set(event.pointerId, event);
    if (start.current || pointers.current.size > 2) return;
    const other = Array.from(pointers.current.values()).find((p) => p.pointerId !== event.pointerId);
    const { rect, image } = geometry();
    const deltaX = event.clientX - previous.clientX;
    const deltaY = event.clientY - previous.clientY;
    const distance = (p: PointerEvent, q: PointerEvent) => Math.hypot(p.clientX - q.clientX, p.clientY - q.clientY);
    setView((current) => {
      let { scale, x, y } = current;
      if (other) {
        const factor = distance(event, other) / Math.max(1, distance(previous, other));
        scale = Math.max(1, Math.min(8, current.scale * factor));
        const focalX = (previous.clientX + other.clientX - rect.width) / 2 - rect.left;
        const focalY = (previous.clientY + other.clientY - rect.height) / 2 - rect.top;
        x += (x - focalX) * (scale / current.scale - 1) + deltaX / 2;
        y += (y - focalY) * (scale / current.scale - 1) + deltaY / 2;
      } else {
        x += deltaX;
        y += deltaY;
      }
      return limitPreviewPan(rect, image, { x, y, scale });
    });
  }

  function end(event: PointerEvent) {
    if (!pointers.current.delete(event.pointerId)) return;
    const down = pressed.current;
    pressed.current = null;
    if (
      down &&
      event.type === 'pointerup' &&
      event.timeStamp - down.timeStamp < 300 &&
      Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 12
    ) {
      if (
        tap.current &&
        event.timeStamp - tap.current.timeStamp < 350 &&
        Math.hypot(event.clientX - tap.current.clientX, event.clientY - tap.current.clientY) < 32
      ) {
        setView((current) => (current.scale > 1 ? fitView : { ...fitView, scale: 2 }));
        tap.current = null;
      } else tap.current = event;
    } else tap.current = null;
    if (start.current && event.type === 'pointerup') {
      const x = event.clientX - start.current.clientX;
      const y = event.clientY - start.current.clientY;
      if (Math.max(Math.abs(x), Math.abs(y)) >= 48) swipe(x, y);
    }
    start.current = null;
  }

  return {
    handlers: { ref: area, onPointerDown: down, onPointerMove: move, onPointerUp: end, onPointerCancel: end },
    imageRatio,
    fit: () => setView(fitView),
    zoomed: view.scale > 1,
    toggleZoom: () => {
      const { rect, image } = geometry();
      setView(view.scale === 1 ? limitPreviewPan(rect, image, { ...fitView, scale: 2 }) : fitView);
    },
    imageStyle: {
      transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
    },
  };
}

interface Original {
  adopted?: boolean;
  path: string;
  assetId: string;
  offline: boolean;
}

export type OpenProgress = { phase: 'download'; percent: number | null } | { phase: 'preparing' };
type Operation = {
  action: 'edit' | 'restore' | 'plan' | 'pin' | 'unpin';
  progress?: OpenProgress;
  choices?: Choice[];
};

type PinPlan = { sourceId: string; size: number | null };
type Choice = Pick<Photo, 'id' | 'originalFileName'>;

function PhotoView({
  visit,
  target,
  tools,
  item,
  phase,
  reveal,
  review,
  albumId,
  offline,
  candidate,
  savedFrame,
  releaseFrame,
  localPreview,
  autoStack,
  stack,
  onStack,
  selectMember,
  scope,
  photo,
  close,
  navigate,
  onSaved,
}: PhotoViewProps & { review: Review; phase: 'visible' | 'waiting' | 'leaving'; reveal?: () => void }) {
  const waiting = phase === 'waiting';
  const leaving = phase === 'leaving';
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const projects = useContext(EditPreviews);
  const sources = useContext(LocalOriginals);
  const localSource =
    target?.checksum && !stack && !onStack && !visit?.unavailable
      ? ((item && displayLocal(item)?.path) ?? sources?.current.get(target.checksum))
      : undefined;
  const deviceEdit = localSource ? projects.get(localSource) : undefined;
  const project = projects.get(visit?.path ?? photo.id) ?? projects.get(photo.id);
  const source = localSource
    ? { path: localSource, project: deviceEdit?.scope === '' && deviceEdit.devicePath ? deviceEdit.key : undefined }
    : undefined;
  const [confirmed, setConfirmed] = useState<{ url: string; frame: Blob }>();
  const frame = project?.preview;
  useLayoutEffect(() => {
    if (!frame) return;
    const url = URL.createObjectURL(frame);
    setConfirmed({ url, frame });
    return () => URL.revokeObjectURL(url);
  }, [frame]);
  if (frame && confirmed?.frame === frame)
    candidate = { path: visit?.path ?? photo.id, ...candidate, editUrl: confirmed.url };
  const [openedWithSavedFrame] = useState(!!savedFrame);
  if (openedWithSavedFrame) candidate = undefined;
  const [hash] = useState(() => placeholder(photo.thumbhash));
  const [brokenLocal, setBrokenLocal] = useState<string>();
  const local =
    candidate?.path === brokenLocal ||
    (visit?.unavailable && !candidate?.editUrl && !(offline && candidate?.previewPath))
      ? undefined
      : candidate;
  useEffect(() => {
    if (
      visit?.unavailable &&
      !visit.checkingAccess &&
      !target &&
      isDevicePath(visit.path) &&
      !visit.device &&
      !visit.editor
    )
      visit.close();
  }, [visit, target]);
  const pending =
    local && !isDevicePath(local.path) && !local.device && !local.previewPath && !local.editUrl
      ? local.path
      : undefined;
  useEffect(() => {
    if (pending) void invoke('update_thumbnail_queue', { paths: [pending] }).catch(() => setBrokenLocal(pending));
  }, [pending]);
  const [retry, setRetry] = useState(0);
  const devicePreview = useImage('', local?.device, true, undefined, 'device', retry);
  const deviceThumbnail = useDeviceImage(candidate?.device);
  const remote =
    !local || (local.device && devicePreview === null) ? (target ?? (!visit ? photo : undefined)) : undefined;
  const [brokenThumbnail, setBrokenThumbnail] = useState<string>();
  const localThumbnail = candidate?.thumbnailPath === brokenThumbnail ? undefined : candidate?.thumbnailPath;
  const cloudThumbnail = useImage(
    scope,
    openedWithSavedFrame || localThumbnail ? undefined : remote,
    false,
    offline,
    'cloud',
    retry,
  );
  const cloudPreview = useImage(
    scope,
    remote,
    true,
    openedWithSavedFrame ? undefined : offline,
    openedWithSavedFrame ? 'saved' : 'cloud',
    retry,
  );
  const thumbnail = localThumbnail ? convertFileSrc(localThumbnail) : (deviceThumbnail ?? cloudThumbnail);
  const preview =
    local?.editUrl ?? (local?.previewPath ? convertFileSrc(local.previewPath) : (devicePreview ?? cloudPreview));
  const displayName =
    !stack && local && !remote && visit
      ? (visit.device?.name ?? visit.path.slice(visit.path.lastIndexOf('/') + 1))
      : photo.originalFileName;
  const thumbnailState = useDecodedImage(thumbnail);
  const previewState = useDecodedImage(preview);
  const [editUrl, setEditUrl] = useState<string>();
  useLayoutEffect(() => {
    if (!savedFrame) return;
    const url = URL.createObjectURL(savedFrame);
    setEditUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [savedFrame]);
  const fallbackImage = openedWithSavedFrame ? savedFrame && editUrl : (!thumbnailState.failed && thumbnail) || hash;
  const previewImage = previewState.failed ? undefined : preview;
  const ready = previewState.ready || thumbnailState.ready || !!savedFrame;
  const missing =
    (previewState.failed && (openedWithSavedFrame || thumbnailState.failed)) ||
    (!remote && (!local || devicePreview === null) && (!thumbnail || thumbnailState.failed));
  // Give fast metadata reads a chance to join the same paint as a cached
  // thumbnail. Never hold the photo for a slow or unavailable server.
  const [actionsReady, setActionsReady] = useState(false);
  useEffect(() => {
    if (!waiting || actionsReady) return;
    const timer = window.setTimeout(() => setActionsReady(true), 80);
    return () => clearTimeout(timer);
  }, [waiting, actionsReady]);
  const present = missing || (ready && (!waiting || actionsReady));
  const show = useEffectEvent(() => reveal?.());
  useLayoutEffect(() => {
    if (present) show();
  }, [
    present,
    review.active,
    review.auto,
    review.rating.value,
    review.rating.last,
    review.rating.pending,
    savedFrame,
    stack,
  ]);
  const [info, setInfo] = useState(false);
  const [conflict, setConflict] = useState<string>();
  const [loadingStack, setLoadingStack] = useState(false);
  const links = stack?.snapshots.filter((s) => s.outputId === photo.id);
  const linked = links?.length === 1 ? links[0] : undefined;
  async function showStack() {
    setMessage('');
    setLoadingStack(true);
    const requestId = uuid();
    request.current = requestId;
    try {
      const result = await invoke<Stack>('mobile_immich_stack', { scope, assetId: photo.id });
      if (request.current !== requestId) return;
      if (result.photos.length) onStack?.(result);
      else setMessage(t('mobile.openFailed'));
    } catch (reason) {
      if (request.current === requestId) setMessage(error(reason));
    } finally {
      if (request.current === requestId) {
        request.current = null;
        setLoadingStack(false);
      }
    }
  }
  const openRequestedStack = useEffectEvent(showStack);
  useEffect(() => {
    if (autoStack) void openRequestedStack();
  }, [autoStack]);
  const [original, setOriginal] = useState<Original & { restored: boolean }>();
  const [operation, setOperation] = useState<Operation>();
  const choices = operation?.choices;
  const progress = operation?.progress;
  const percent = progress?.phase === 'download' ? progress.percent : undefined;
  // A null status means the original can be pinned. Pending and failed lookups
  // must never offer that action, even when revisiting a previously pinned photo.
  const [more, setMore] = useState(false);
  const [pinStatus, setPinStatus] = useState<PinStatus>('loading');
  const pinned = Array.isArray(pinStatus) ? pinStatus : null;
  const [pinRevision, refreshPin] = useState(0);
  const [plan, setPlan] = useState<PinPlan>();
  useEffect(() => {
    if (original || !target) return;
    let active = true;
    void invoke<string[] | null>('mobile_immich_pin_status', { scope, photo })
      .then((value) => {
        if (active) setPinStatus(value);
      })
      .catch(() => {
        if (!active) return;
        setPinStatus('unavailable');
        setMessage(t('mobile.libraryFailed'));
      });
    return () => {
      active = false;
    };
  }, [scope, photo, pinRevision, original, t, target]);
  useEffect(() => {
    if (!original) return;
    return () => {
      window.dispatchEvent(new Event('immich-pending'));
      void invoke('mobile_immich_cache', { scope, closed: original.assetId }).catch(() =>
        setMessage(t('mobile.editor.saveFailed')),
      );
    };
  }, [scope, original, t]);
  const [message, setNotice] = useState<{ text: string; role: 'status' | 'alert' }>();
  function setMessage(text: string, role: 'status' | 'alert' = 'alert') {
    setNotice(text ? { text, role } : undefined);
  }
  const download = useOriginalDownload();
  const editorOpen = !!visit?.editor || !!original || operation?.action === 'edit';
  const linkedEdit = useRef<string>('');
  useEffect(() => {
    // A match is allowed to join a project only after the open local editor
    // has finished. linkOnly cannot download an uncached original.
    if (
      !deviceEdit ||
      !source?.project ||
      !target ||
      offline ||
      editorOpen ||
      leaving ||
      waiting ||
      projects.has(target.id)
    )
      return;
    const token = JSON.stringify([scope, target.id, deviceEdit.key, deviceEdit.edited]);
    if (linkedEdit.current === token) return;
    linkedEdit.current = token;
    void invoke<Original>('mobile_immich_open', {
      scope,
      selection: { assetId: target.id, local: source, linkOnly: true },
      requestId: uuid(),
      progress: new Channel<OpenProgress>(),
    })
      .then(async (result) => {
        if (!result.adopted || result.assetId !== target.id) return;
        await shareDeviceEdit(deviceEdit, scope, target);
        window.dispatchEvent(new Event('immich-resume'));
      })
      .catch(() => {
        linkedEdit.current = '';
      });
  }, [deviceEdit, source, target, scope, offline, editorOpen, leaving, waiting, projects]);
  const downloading = !!operation || !!plan;
  const request = useRef<string | null>(null);
  function cancel() {
    const requestId = request.current;
    request.current = null;
    if (requestId) void invoke('mobile_immich_cancel', { requestId });
  }
  useLayoutEffect(() => cancel, []);
  function error(reason: unknown, assetId = photo.id) {
    if (reason === 'conflict') setConflict(assetId);
    return t(reason === 'changed' ? 'mobile.openFailed' : (syncError(reason) ?? 'mobile.openFailed'));
  }
  async function edit(sourceId?: string, action: Operation['action'] = 'edit', restore?: Snapshot) {
    if (request.current) return;
    const requestId = uuid();
    request.current = requestId;
    setMessage('');
    setOperation({ action });
    let next: Operation | undefined;
    setPlan(undefined);
    const progress = new Channel<OpenProgress>();
    progress.onmessage = (value) => {
      if (request.current === requestId) setOperation({ action, progress: value });
    };
    try {
      if (action === 'plan') {
        const result = await invoke<PinPlan | { choices: Choice[] }>('mobile_immich_prepare_pin', {
          scope,
          assetId: photo.id,
          sourceId,
        });
        if (request.current !== requestId) return;
        if ('choices' in result) next = { action, choices: result.choices };
        else setPlan(result);
        return;
      }
      if (action === 'unpin') {
        await invoke('mobile_immich_unpin', { scope, assetId: photo.id });
        setPinStatus(null);
        window.dispatchEvent(new Event('immich-pins-changed'));
        await invoke('mobile_immich_cache', { scope });
        return;
      }
      const result = await download.open<Original | { choices: Choice[] }>(displayName, {
        scope,
        selection: {
          assetId: photo.id,
          local: action === 'edit' ? source : undefined,
          sourceId,
          restore,
          pin: action === 'pin' ? photo : undefined,
        },
        requestId,
        progress,
      });
      if (action === 'pin' && !('choices' in result)) window.dispatchEvent(new Event('immich-pins-changed'));
      if (request.current !== requestId) return;
      if ('choices' in result) next = { action, choices: result.choices };
      else if (action === 'pin') {
        setPinStatus('loading');
        refreshPin((n) => n + 1);
      } else {
        setPinStatus('loading');
        if (result.adopted && deviceEdit) await shareDeviceEdit(deviceEdit, scope, photo);
        setOriginal({ ...result, restored: action === 'restore' });
        if (restore) void persist(result.assetId);
      }
    } catch (reason) {
      if (request.current === requestId && reason !== 'canceled') setMessage(error(reason, restore?.sourceId));
    } finally {
      if (request.current === requestId) {
        request.current = null;
        setOperation(next);
      }
    }
  }
  async function persist(assetId = original!.assetId) {
    try {
      await invoke('mobile_immich_sync', { scope, assetId });
      setMessage('');
    } catch (reason) {
      if (reason === 'conflict') setOriginal(undefined);
      setMessage(
        reason === 'offline' || reason === 'storage' || reason === 'changed'
          ? t('mobile.storage.localCopy')
          : error(reason, assetId),
      );
    }
  }
  const { handlers, imageRatio, zoomed, fit, toggleZoom, imageStyle } = usePhotoGestures(photo, (x, y) => {
    if (loadingStack || choices || plan || request.current || original) return;
    if (info) setInfo(false);
    else if (Math.abs(x) > Math.abs(y)) navigate(x < 0 ? 1 : -1);
    else if (y > 0) dismiss();
    else if (!leaving) setInfo(true);
  });
  const framing = project?.framing ?? '[null,0]';
  const previousFraming = useRef(framing);
  useLayoutEffect(() => {
    if (previousFraming.current !== framing) fit();
    previousFraming.current = framing;
  }, [framing]);
  const [detail, setDetail] = useState<string>();
  const requestOriginal = useEffectEvent(download.open<Original>);
  const deviceId = local?.device?.id;
  const path = local?.path;
  const detailAllowed =
    ready && zoomed && !editorOpen && !leaving && !local?.editUrl && !savedFrame && !item?.local?.is_edited;
  const remoteId = target?.id;
  useEffect(() => {
    if (!detailAllowed || document.hidden) return;
    const image = dialog.current?.querySelector<HTMLImageElement>('.viewer-area img[alt]:not([alt=""])');
    if (
      !image ||
      Math.max(image.naturalWidth, image.naturalHeight) >= Math.max(photo.width || Infinity, photo.height || Infinity)
    )
      return;
    const abort = new AbortController();
    const requestId = uuid();
    let url: string | undefined;
    let fetching = false;
    async function load() {
      if (deviceId) {
        const bytes = await invoke<string>('mobile_device_image', { id: deviceId, preview: true, detail: true });
        if (!abort.signal.aborted) setDetail('data:image/jpeg;base64,' + bytes);
        return;
      }
      let file = path;
      if (!file && remoteId) {
        fetching = true;
        const result = await requestOriginal(
          photo.originalFileName,
          {
            scope,
            requestId,
            progress: new Channel<OpenProgress>(),
            selection: { assetId: remoteId, sourceId: remoteId, detail: true },
          },
          abort.signal,
        );
        fetching = false;
        if (result.assetId !== remoteId || abort.signal.aborted) return;
        file = result.path;
      }
      if (!file) return;
      const bytes = await invoke<ArrayBuffer>('generate_preview_for_path', { path: file, jsAdjustments: {} });
      if (abort.signal.aborted) return;
      url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
      setDetail(url);
    }
    function stop() {
      if (fetching) void invoke('mobile_immich_cancel', { requestId });
      abort.abort();
      if (url) URL.revokeObjectURL(url);
      setDetail(undefined);
    }
    const visibility = () => {
      if (document.hidden) stop();
    };
    document.addEventListener('visibilitychange', visibility);
    void load().catch(() => {}); // Leave the decoded preview in place if more detail isn't available.
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      stop();
    };
  }, [scope, deviceId, path, remoteId, detailAllowed, photo.width, photo.height, photo.originalFileName]);
  const hold = useRef<number | undefined>(undefined);
  const origin = useRef<{ x: number; y: number } | undefined>(undefined);
  const [comparing, setComparing] = useState(false);
  const [before, setBefore] = useState<string>();
  const edited = !!(local?.editUrl || item?.local?.is_edited);
  useEffect(() => {
    if (!comparing || !project?.before) return;
    const url = URL.createObjectURL(project.before);
    setBefore(url);
    return () => {
      URL.revokeObjectURL(url);
      setBefore(undefined);
    };
  }, [comparing, project?.before]);
  function release() {
    clearTimeout(hold.current);
    origin.current = undefined;
    setComparing(false);
  }
  useEffect(() => {
    const stop = () => release();
    document.addEventListener('visibilitychange', stop);
    return () => {
      clearTimeout(hold.current);
      document.removeEventListener('visibilitychange', stop);
    };
  }, []);
  function dismiss() {
    if (more) setMore(false);
    else if (loadingStack) {
      request.current = null;
      setLoadingStack(false);
    } else if (request.current) {
      cancel();
      setOperation(undefined);
    } else if (choices) setOperation(undefined);
    else if (plan) setPlan(undefined);
    else if (info) setInfo(false);
    else if (review.active) review.toggle();
    else close();
  }
  useLayoutEffect(() => {
    if (waiting) return;
    const target = dialog.current!;
    target.showModal();
    return () => target.close();
  }, [waiting]);
  useEffect(() => {
    if (waiting || (editorOpen && !choices) || conflict) return;
    function back(event: Event) {
      if (dialog.current?.querySelector('dialog[open]') || document.querySelector('dialog[data-match][open]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    }
    window.addEventListener('mobile-back', back, true);
    return () => window.removeEventListener('mobile-back', back, true);
  }, [dismiss, editorOpen, conflict, choices, waiting]);
  return (
    <dialog
      ref={dialog}
      onPointerDown={(event) => {
        // A disabled action bar is inert while the first image decodes.
        // Its empty space is still part of the swipe surface.
        if (event.target === event.currentTarget && (!ready || leaving)) handlers.onPointerDown(event);
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (editorOpen) window.dispatchEvent(new Event('mobile-back', { cancelable: true }));
        else dismiss();
      }}
      aria-label={displayName}
      className="photo-screen size-full max-h-none max-w-none overflow-hidden text-ink open:flex"
    >
      <div
        inert={editorOpen}
        className="viewer-area"
        {...handlers}
        onContextMenu={edited ? (event) => event.preventDefault() : undefined}
        onPointerDown={(event) => {
          handlers.onPointerDown(event);
          if (
            !event.isPrimary ||
            !ready ||
            !edited ||
            leaving ||
            (event.target instanceof Element && event.target.closest('button'))
          )
            return release();
          origin.current = { x: event.clientX, y: event.clientY };
          hold.current = window.setTimeout(() => setComparing(true), 420);
        }}
        onPointerMove={(event) => {
          if (origin.current && Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 10)
            release();
          handlers.onPointerMove(event);
        }}
        onPointerUp={(event) => {
          release();
          handlers.onPointerUp(event);
        }}
        onPointerCancel={(event) => {
          release();
          handlers.onPointerCancel(event);
        }}
        onLostPointerCapture={release}
      >
        {fallbackImage && (!missing || savedFrame) && (
          <img
            className="viewer-image data-[ready=true]:opacity-0"
            style={imageStyle}
            data-ready={previewState.ready}
            src={fallbackImage}
            alt={
              !waiting &&
              (savedFrame || (thumbnailState.ready && !previewState.ready && (previewState.failed || !local)))
                ? displayName
                : ''
            }
            onLoad={({ currentTarget }) => {
              const aspect = setPreviewAspect(currentTarget);
              if (!thumbnail || thumbnailState.failed) return;
              if (!previewState.ready) imageRatio.current = aspect;
              thumbnailState.onLoad();
            }}
            onError={() => {
              if (localThumbnail) setBrokenThumbnail(localThumbnail);
              else thumbnailState.onError();
            }}
          />
        )}
        {previewImage && (
          <img
            className={openedWithSavedFrame ? 'viewer-image' : 'viewer-image opacity-0 data-[ready=true]:opacity-100'}
            style={imageStyle}
            data-ready={previewState.ready}
            src={previewImage}
            alt={!waiting && previewState.ready ? displayName : ''}
            onLoad={({ currentTarget }) => {
              const aspect = setPreviewAspect(currentTarget);
              if (local?.editUrl && imageRatio.current && Math.abs(imageRatio.current - aspect) > 0.01) fit();
              imageRatio.current = aspect;
              previewState.onLoad();
              if (savedFrame) releaseFrame();
            }}
            onError={() => {
              if (local && !remote) setBrokenLocal(local.path);
              else previewState.onError();
            }}
          />
        )}
        {detailAllowed && detail && (
          <img
            className="viewer-image"
            src={detail}
            alt=""
            style={imageStyle}
            onLoad={(e) => setPreviewAspect(e.currentTarget)}
            onError={() => setDetail(undefined)}
          />
        )}
        {comparing &&
          (project?.before ? (
            before && (
              <img
                className="viewer-image"
                src={before}
                style={imageStyle}
                alt={t('modals.collage.original')}
                onLoad={(event) => setPreviewAspect(event.currentTarget)}
              />
            )
          ) : (
            <p role="status" className="absolute inset-x-4 bottom-4 rounded-control bg-sheet/95 p-3 text-center">
              {t('mobile.viewer.noOriginal')}
            </p>
          ))}
        {missing && (
          <div
            className={
              savedFrame
                ? 'absolute inset-x-4 top-16 z-30 mx-auto w-fit rounded-control bg-sheet/95 px-4 py-2 text-sm'
                : 'grid h-full place-items-center overflow-auto px-6 text-center text-sm'
            }
          >
            <div>
              <p role="alert">{t(savedFrame ? 'mobile.savedPreviewUnavailable' : 'mobile.remoteUnavailable')}</p>
              {!savedFrame && (
                <button
                  className="min-h-touch px-gutter text-accent"
                  onClick={() => {
                    setBrokenLocal(undefined);
                    setBrokenThumbnail(undefined);
                    if (visit && !isDevicePath(visit.path) && !visit.device)
                      void invoke('update_thumbnail_queue', { paths: [visit.path] }).catch(() =>
                        setBrokenLocal(visit.path),
                      );
                    setRetry((n) => n + 1);
                  }}
                >
                  {t('ui.errors.retry')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      <div inert={editorOpen || downloading || info} className="viewer-header" onPointerDown={handlers.onPointerDown}>
        <button className={button} aria-label={t('modals.culling.close')} onClick={dismiss}>
          <ArrowLeft className="rtl:rotate-180" />
        </button>
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            {local?.editUrl && (
              <SlidersHorizontal size={16} className="shrink-0" role="img" aria-label={t('mobile.viewer.edited')} />
            )}
            <span className="truncate">{displayName}</span>
          </div>
          {offline && ready && (
            <span role="status" className="block text-xs text-muted [overflow-wrap:anywhere]">
              {t('immich.sync.offline')}
            </span>
          )}
        </div>
        {(leaving || (!waiting && !ready && !missing)) && <PhotoLoadingIndicator />}
        <button
          className={button + ' ms-auto'}
          inert={leaving}
          onClick={toggleZoom}
          aria-label={t(zoomed ? 'ui.bottomBar.zoomLabelReset' : 'modals.transform.zoomInTooltip')}
        >
          {zoomed ? <ZoomOut /> : <ZoomIn />}
        </button>
        {onStack && !stack && (
          <button
            className={button}
            inert={leaving}
            disabled={loadingStack}
            aria-label={t('mobile.versions.stack')}
            onClick={() => void showStack()}
          >
            {loadingStack ? <LoaderCircle className="animate-spin" /> : <Layers />}
          </button>
        )}
        <button
          className={button}
          inert={leaving}
          aria-expanded={info}
          onClick={() => setInfo(!info)}
          aria-label={t('editor.metadata.title')}
        >
          <Info />
        </button>
      </div>
      {visit?.editor ??
        (editorOpen && (
          <MobileEditor
            path={original?.path}
            devicePath={localSource || undefined}
            remote={original && { scope, sourceId: original.assetId, photo }}
            startup={original?.restored ? undefined : { filename: displayName, progress, choosing: !!choices }}
            preview={(previewState.ready && previewImage) || fallbackImage || undefined}
            onClose={() => (original ? setOriginal(undefined) : dismiss())}
            onPersist={persist}
            onSave={async (adjustments, frame) => {
              if (!original) return;
              setMessage('');
              try {
                const saved = await invoke<Saved>('mobile_immich_save', {
                  scope,
                  assetId: original.assetId,
                  adjustments,
                });
                await rememberVersion({ scope, sourceId: original.assetId, photo }, saved.cover);
                setOriginal(undefined);
                if (dialog.current) onSaved(saved, frame);
              } catch (reason) {
                if (reason === 'queued') {
                  await rememberVersion({ scope, sourceId: original.assetId, photo });
                  setOriginal(undefined);
                  setMessage(t('mobile.queue.saved'), 'status');
                  return;
                }
                if (reason === 'conflict' || reason === 'changed') {
                  setOriginal(undefined);
                  setMessage(reason === 'changed' ? t('mobile.storage.localCopy') : error(reason, original.assetId));
                }
                throw reason;
              }
            }}
          />
        ))}
      {download.dialog}
      {conflict && (
        <ImmichConflict
          scope={scope}
          assetId={conflict}
          close={() => setConflict(undefined)}
          resolved={() => {
            setConflict(undefined);
            window.dispatchEvent(new Event('immich-resume'));
            if (!stack) void edit();
          }}
          error={error}
        />
      )}
      {message && (
        <div
          role={message.role}
          className="pointer-events-none absolute inset-x-4 top-16 z-30 mx-auto w-fit rounded-control bg-sheet/95 px-4 py-2 text-sm text-accent"
        >
          {message.text}
        </div>
      )}
      {(!editorOpen || choices) && !info && downloading && (
        <div className="viewer-sheet z-30 mb-4 flex max-h-[60%] w-fit max-w-[90%] flex-col rounded-sheet">
          {operation && !choices ? (
            <button className="flex min-h-touch items-center gap-2 px-5" onClick={dismiss}>
              <LoaderCircle size={18} className="animate-spin" />
              {typeof percent === 'number' && percent + '%'} {t('library.jobs.cancelDownload')}
              <X />
            </button>
          ) : choices ? (
            <>
              <div className="flex items-center justify-between ps-gutter text-accent">
                <h2>{t('modals.transform.original')}</h2>
                <button className={button} onClick={dismiss} aria-label={t('modals.confirm.cancel')}>
                  <X />
                </button>
              </div>
              {choices.map((choice) => (
                <button
                  key={choice.id}
                  className="min-h-touch px-gutter text-start break-all"
                  onClick={() => void edit(choice.id, operation.action)}
                >
                  {choice.originalFileName}
                </button>
              ))}
            </>
          ) : plan ? (
            <div className="flex flex-col p-2">
              <div className="flex items-center justify-between gap-3 ps-3">
                <span>
                  {t('modals.transform.original')} · {plan.size === null ? '?' : formatBytes(plan.size, t)}
                </span>
                <button className={button} aria-label={t('modals.confirm.cancel')} onClick={dismiss}>
                  <X />
                </button>
              </div>
              <button className="primary-button" onClick={() => void edit(plan.sourceId, 'pin')}>
                {t('mobile.offline.pin')}
              </button>
            </div>
          ) : null}
        </div>
      )}
      {/* Preserve the exact space used by the bar, review and any wrapped labels during downloads. */}
      {visit?.unavailable &&
        !visit.checkingAccess &&
        !target &&
        !isDevicePath(visit.path) &&
        !visit.path.includes('/external-edits/') && (
          <p role="alert" className="px-gutter py-3">
            {t('mobile.openFailed')}
          </p>
        )}
      {!editorOpen && (!visit?.unavailable || target || visit.path.includes('/external-edits/')) && (
        <div
          className={'viewer-actions items-center' + (downloading || info ? ' invisible' : '')}
          inert={downloading || info || leaving || !ready}
          aria-disabled={leaving || !ready}
        >
          {stack && !review.active && (
            <div className="flex w-[min(96vw,32rem)] min-h-0 flex-col items-center gap-2 overflow-y-auto p-2">
              <div className="flex w-full shrink-0 gap-1 overflow-x-auto">
                {stack.photos.map((item) => (
                  <button
                    key={item.id}
                    ref={(node) => {
                      if (item.id === photo.id) node?.scrollIntoView({ block: 'nearest', inline: 'center' });
                    }}
                    aria-label={item.originalFileName}
                    aria-pressed={item.id === photo.id}
                    className="size-16 shrink-0 overflow-hidden rounded-control border-2 border-transparent aria-pressed:border-accent"
                    onClick={() => selectMember(item)}
                  >
                    <MemberThumbnail scope={scope} photo={item} local={localPreview?.(item)} />
                  </button>
                ))}
              </div>
              {!linked && (
                <>
                  <p className="py-2 text-sm text-muted">{t('mobile.versions.unlinked')}</p>
                  {!!stack.snapshots.length && (
                    <details className="w-full px-3">
                      <summary className="min-h-touch py-3 text-center text-accent">
                        {t('editor.snapshots.title')}
                      </summary>
                      {stack.snapshots.map((snapshot) => (
                        <button
                          key={snapshot.sourceId + snapshot.snapshotId}
                          className="block min-h-touch w-full text-start break-all"
                          onClick={() => void edit(snapshot.sourceId, 'restore', snapshot)}
                        >
                          {stack.photos.find((p) => p.id === snapshot.sourceId)?.originalFileName} · {snapshot.name}
                        </button>
                      ))}
                    </details>
                  )}
                </>
              )}
            </div>
          )}
          {!!pinned?.length && (
            <p role="alert" className="max-w-xs overflow-y-auto px-4 py-2 text-sm [overflow-wrap:anywhere]">
              {t('video.mediaPool.missing')} · {pinned.join(', ')}
            </p>
          )}
          {!target && visit ? (
            <>
              <ImmichActions
                scope={scope}
                offline={offline}
                photos={noTargets}
                items={item ? [item] : []}
                local={tools}
                finish={visit.close}
                localViewer={{
                  ...visit,
                  review,
                  photo,
                  info: () => setInfo(true),
                  more,
                  setMore,
                  context: (
                    <div className="min-w-0 flex-1 truncate text-sm text-muted" onPointerDown={handlers.onPointerDown}>
                      {visit.notice ?? t('mobile.deviceAlbums.title')}
                    </div>
                  ),
                }}
              />
            </>
          ) : (
            <ImmichActions
              info={() => setInfo(true)}
              onReady={waiting && !actionsReady ? () => setActionsReady(true) : undefined}
              review={review}
              albumId={albumId}
              scope={scope}
              photo={photo}
              readOnly={!target}
              offline={offline}
              stack={!!stack}
              loadingStack={loadingStack || downloading || info}
              edit={!target || (stack && !linked) ? undefined : () => void edit(linked?.sourceId, 'edit', linked)}
              pinStatus={pinStatus}
              changePin={(action) => void edit(undefined, action)}
              more={more}
              setMore={setMore}
            />
          )}
        </div>
      )}
      {info && (
        <PhotoInfo
          item={item}
          scope={scope}
          photo={photo}
          name={displayName}
          local={!!local && !remote}
          preview={previewState.ready ? previewImage : fallbackImage}
          close={() => setInfo(false)}
          versions={
            onStack && !stack
              ? () => {
                  setInfo(false);
                  void showStack();
                }
              : undefined
          }
        />
      )}
    </dialog>
  );
}

function MemberThumbnail({
  scope,
  photo,
  local,
  offline,
}: {
  scope: string;
  photo: Photo;
  local?: LocalPreview;
  offline?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const device = useDeviceImage(local?.device);
  if (local?.editUrl) return <img src={local.editUrl} alt="" className="size-full object-cover" />;
  if (!local || failed || device === null) {
    if (photo.id.startsWith('/') || isDevicePath(photo.id)) return <Smartphone className="mx-auto text-muted" />;
    return <Thumbnail scope={scope} photo={photo} offline={offline} />;
  }
  if (device) return <img src={device} alt="" className="size-full object-cover" />;
  return local.thumbnailPath ? (
    <img
      className="size-full object-cover"
      alt=""
      src={convertFileSrc(local.thumbnailPath)}
      onError={() => setFailed(true)}
    />
  ) : null;
}
