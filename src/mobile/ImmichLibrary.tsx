import { usePhotoMatches } from './usePhotoMatches';
import { EditPreviews, LocalOriginals, reconcileVersions } from './recentEdits';
import { ActionNotices, ActionFeedback } from './ImmichActionUI';
import { useFavoriteRejections } from './immichFavorites';
import { useAlbumRevision } from './albumMembership';
import { ArchiveFeedback, ArchiveView, useArchive, type Collection } from './ImmichArchive';
import { useImmichSelection } from './ImmichSelection';
import type { SelectionTools } from './SelectionTools';
import { syncError } from './ImmichConflict';
import type { SearchSelection } from './ImmichSearch';
import { ImmichViewer, type Saved, type LocalPreview, type LocalVisit } from './ImmichViewer';
import { acquireThumbnail, outsideGrid, Thumbnail, thumbnailMargin, type Photo } from './ImmichThumbnail';
import type { ImageFile } from '@rapidraw/types/library';
import { hashScreens, preparePlaceholders } from './thumbHashes';
import { useGalleryViewport, headingHeight } from './useGalleryViewport';
import { displayLocal, mergeGallery, type GalleryItem } from './gallery';
import clsx from 'clsx';
import { SlidersHorizontal, CloudOff, Images, LoaderCircle, Layers } from 'lucide-react';
import {
  createContext,
  useContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type TouchEvent,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';

interface Page {
  items: Photo[];
  more: boolean;
}

interface Replay {
  outputs: Saved[];
  pending: number;
  error?: string | null;
}

export interface Timeline extends Page {
  sessionId?: string;
  userId?: string;
  serverUrl: string;
  userName: string;
  version: string;
  scope: string;
  offline: boolean;
  connectionError?: string | null;
}

function dayLabels(language: string, today: number) {
  const relative = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  const year = new Date(today).getUTCFullYear();
  const recent = new Intl.DateTimeFormat(language, { month: 'long', day: 'numeric', timeZone: 'UTC' });
  const full = new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: 'UTC' });
  return (day: string) => {
    const date = new Date(day);
    const offset = (date.getTime() - today) / 86_400_000;
    if (offset === 0 || offset === -1) {
      const label = relative.format(offset, 'day');
      return label.charAt(0).toLocaleUpperCase(language) + label.slice(1);
    }
    return (date.getUTCFullYear() === year ? recent : full).format(date);
  };
}

function groupDays(items: GalleryItem[]) {
  const days = new Map<string, GalleryItem[]>();
  for (const photo of items) {
    const day =
      photo.fileCreatedAt && Number.isFinite(Date.parse(photo.fileCreatedAt)) ? photo.fileCreatedAt.slice(0, 10) : '';
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(photo);
  }
  return days;
}

function firstPage(timeline: Timeline | undefined, filtered: boolean) {
  return {
    source: timeline,
    items: filtered ? [] : (timeline?.items ?? []),
    more: filtered || !!timeline?.more,
    page: filtered ? 0 : 1,
    month: '',
  };
}

const StackContext = createContext<{ stacks: Map<string, Saved>; applySaved: (saved: Saved) => void } | null>(null);

export function ImmichStacks({ timeline, children }: { timeline?: Timeline; children: ReactNode }) {
  const originals = useRef<ReadonlyMap<string, string>>(new Map());
  const [stacks, setStacks] = useState(new Map<string, Saved>());
  const [source, setSource] = useState(timeline);
  if (source !== timeline) {
    setSource(timeline);
    setStacks(new Map());
  }
  useEffect(() => {
    let active = true;
    if (!timeline) return;
    void invoke<Saved[]>('mobile_immich_stacks', { scope: timeline.scope, offline: timeline.offline })
      .then((results) => {
        if (!active) return;
        setStacks((current) => {
          const next = new Map(current);
          for (const stack of results) for (const id of stack.members) if (!next.has(id)) next.set(id, stack);
          return next;
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [timeline]);
  const applySaved = useCallback((saved: Saved) => {
    setStacks((current) => {
      // A repeated acknowledgement must not demote a later cover.
      const known = current.get(saved.cover.id);
      if (saved.jobId && known && saved.members.every((id) => known.members.includes(id))) return current;
      const next = new Map(current);
      for (const id of saved.members) next.set(id, saved);
      return next;
    });
  }, []);
  return (
    <LocalOriginals.Provider value={originals}>
      <StackContext.Provider value={{ stacks, applySaved }}>{children}</StackContext.Provider>
    </LocalOriginals.Provider>
  );
}

export { LibraryHeader } from './MobileNavigation';

export function ImmichLibrary({
  timeline,
  albumId,
  collection,
  photos,
  search,
  local,
  onTimeline,
  header,
}: {
  header?: ReactNode;
  timeline?: Timeline;
  onTimeline?: (page: { source?: Timeline; items: Photo[] }) => void;
  local?: SelectionTools & {
    select?: (items: GalleryItem[]) => GalleryItem[];
    editPreviews?: ReadonlyMap<string, string>;
    images?: ImageFile[];
    checksums: Record<string, string>;
    cached?: Set<string>;
    scanning?: boolean;
    preview: (photo: Photo | string) => LocalPreview | undefined;
    selected: string | null;
    inert: boolean;
    open: (path: string | null) => void;
    failed: () => void;
    toolbar: ReactNode;
    tile: (image: ImageFile) => ReactNode;
    viewer?: LocalVisit;
  };
  albumId?: string;
  collection?: Collection;
  photos?: Photo[];
  search?: SearchSelection;
}) {
  const filtered = !!(albumId || search || collection || photos);
  const archive = useArchive();
  const rejected = useFavoriteRejections(filtered ? undefined : timeline?.scope);
  const view = collection ?? (filtered && (!local || local.editPreviews) ? 'results' : 'timeline');
  const { t, i18n } = useTranslation();
  const scope = timeline?.scope ?? '';
  const edits = useContext(EditPreviews);
  const { stacks: allStacks, applySaved } = useContext(StackContext)!;
  const stacks = useMemo(() => archive.visibleStacks(allStacks, view), [archive, allStacks, view]);
  const [months, setMonths] = useState<string[]>([]);
  const [result, setResult] = useState(() => firstPage(timeline, filtered));
  useLayoutEffect(() => {
    onTimeline?.(result);
  }, [onTimeline, result]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ month: string; page: number; message: ConnectionError }>();
  const grid = useRef<HTMLDivElement>(null);
  const pendingMonth = useRef<string | null>(null);
  const generation = useRef(0);

  const [columns, setColumns] = useState<number>();
  const pinch = useRef<{ distance: number; columns: number; key: string; y: number } | null>(null);

  function zoom(event: TouchEvent<HTMLDivElement>) {
    if (event.touches.length !== 2) {
      pinch.current = null;
      return;
    }
    const a = event.touches[0];
    const b = event.touches[1];
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (!pinch.current) {
      const x = (a.clientX + b.clientX) / 2;
      const y = (a.clientY + b.clientY) / 2;
      const tile =
        document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-key]') ??
        document.elementFromPoint(x + 3, y + 3)?.closest<HTMLElement>('[data-key]');
      if (!tile || !event.currentTarget.contains(tile)) return;
      pinch.current = {
        distance,
        columns: Math.round(event.currentTarget.clientWidth / tile.offsetWidth),
        key: tile.dataset.key!,
        y: tile.getBoundingClientRect().top - event.currentTarget.getBoundingClientRect().top,
      };
    } else {
      const start = pinch.current;
      setColumns(Math.min(8, Math.max(2, Math.round((start.columns * start.distance) / distance))));
    }
  }

  if (result.source !== timeline) {
    const next = firstPage(timeline, filtered);
    // Keep already paged-in photos addressable during background revalidation.
    if (timeline && timeline.scope === result.source?.scope) {
      if ((filtered && result.items.length) || result.month) {
        Object.assign(next, result, { source: timeline });
      } else if (!filtered && (result.page > 1 || result.source.offline) && next.more) {
        next.page = result.page;
        if (result.page > 1) next.more = result.more;
        next.items = Array.from(new Map([...result.items, ...next.items].map((photo) => [photo.id, photo])).values());
        next.items.sort((a, b) => (b.fileCreatedAt ?? '').localeCompare(a.fileCreatedAt ?? ''));
      }
    }
    setResult(next);
    setFailed(undefined);
    setBusy(false);
  }

  useLayoutEffect(() => {
    return () => {
      generation.current++;
    };
  }, [scope, timeline, albumId, search]);

  useEffect(() => {
    if ((!collection && !search) || !result.more) return;
    // Removing rows shifts Immich's offsets. Keep the loaded window and
    // refill from the start when the user reaches its lower bound.
    function moved() {
      generation.current++;
      setBusy(false);
      setFailed(undefined);
      setResult((current) => ({ ...current, page: 0 }));
    }
    window.addEventListener('immich-moved', moved);
    return () => window.removeEventListener('immich-moved', moved);
  }, [collection, search, result.more]);

  const [refresh, setRefresh] = useState<'progress' | 'complete'>();
  useEffect(() => {
    if (filtered || !timeline) return;
    let active = true;
    function months() {
      void invoke<string[]>('mobile_immich_months', { scope })
        .then((values) => {
          if (active) setMonths(values);
        })
        .catch(() => {});
    }
    function indexed(event: Event) {
      months();
      const complete = (event as CustomEvent).detail.complete;
      setRefresh((pending) => (complete || pending === 'complete' ? 'complete' : 'progress'));
    }
    months();
    window.addEventListener('immich-indexed', indexed);
    return () => {
      active = false;
      window.removeEventListener('immich-indexed', indexed);
    };
  }, [scope, timeline, filtered]);

  useEffect(() => {
    if (!refresh || filtered || !timeline || busy) return;
    let active = true;
    async function update() {
      // Only the loaded window needs refreshing. Leave scroll anchoring to the viewport.
      if (refresh === 'progress' && result.more) {
        setRefresh(undefined);
        return;
      }
      const next = await invoke<Page>('mobile_immich_page', {
        scope,
        month: result.month || null,
        page: 1,
        pages: result.page,
      });
      // New arrivals can displace the visible row beyond the old page count.
      // Reach the previous lower bound before replacing the viewport, even
      // when the photo at that boundary was removed during synchronization.
      let page = result.page;
      const boundary = result.items.at(-1);
      const month = result.month || null;
      while (active && next.more && boundary) {
        const last = next.items.at(-1);
        if (!last || (last.fileCreatedAt ?? '') < (boundary.fileCreatedAt ?? '')) break;
        if (last.fileCreatedAt === boundary.fileCreatedAt && last.id <= boundary.id) break;
        const older = await invoke<Page>('mobile_immich_page', { scope, month, page: ++page });
        if (!older.items.length) break;
        next.items.push(...older.items);
        next.more = older.more;
      }
      if (active) {
        setRefresh(undefined);
        setResult({ ...result, ...next, page });
      }
    }
    void update().catch(() => {
      if (active) setRefresh(undefined);
    });
    return () => {
      active = false;
    };
  }, [scope, timeline, filtered, refresh, result, busy]);

  const [pageItems, setPageItems] = useState<Photo[]>();
  const load = useCallback(
    async (month: string, page: number, throughPage = page) => {
      const current = ++generation.current;
      setBusy(true);
      setFailed(undefined);
      try {
        // Refresh a previously loaded album as one window. Publishing only
        // page one would temporarily orphan selected IDs and the filmstrip.
        const fetchPage = (page: number) =>
          invoke<Page>('mobile_immich_page', { scope, month: month || null, page, albumId, search, collection });
        const append = page > 1;
        const next = await fetchPage(page);
        while (current === generation.current && next.more && page < throughPage) {
          const batch = await fetchPage(++page);
          next.items.push(...batch.items);
          next.more = batch.more;
        }
        if (current !== generation.current) return;
        const previous = page === 1 && !collection && !search ? [] : result.items;
        const items = Array.from(new Map([...previous, ...next.items].map((photo) => [photo.id, photo])).values());
        // A batch of new uploads can shift a whole page of known IDs into the next page.
        // Only Immich (or the offline index) knows whether older pages still exist.
        if (append) setPageItems(next.items);
        setResult({ source: timeline, items, more: next.more, month, page });
        if (page === 1 && !previous.length && !result.items.length) {
          pendingMonth.current = month;
        }
      } catch (reason) {
        if (current !== generation.current) return;
        setFailed({ month, page, message: connectionError(reason) });
        if (reason === 'offline' && !timeline?.offline)
          window.dispatchEvent(new CustomEvent('immich-offline', { detail: scope }));
      } finally {
        if (current === generation.current) setBusy(false);
      }
    },
    [scope, timeline, albumId, search, collection, result.items],
  );

  const albumRevision = useAlbumRevision(albumId ? scope : undefined);
  const reloadAlbum = useEffectEvent(() => {
    if (albumId && result.page) void load('', 1, result.page);
  });
  useEffect(() => {
    reloadAlbum();
  }, [albumRevision]);

  const [replay, setReplay] = useState<Replay>();
  useEffect(() => {
    if (filtered || !timeline) return;
    let active = true;
    let running = false;
    let next: boolean | undefined;
    async function run(publish: boolean) {
      if (running) {
        next = next || publish;
        return;
      }
      running = true;
      try {
        const report = await invoke<Replay>('mobile_immich_resume', { scope, publish });
        if (report.outputs.length) await reconcileVersions(scope, report.outputs);
        if (active) {
          report.outputs.forEach(applySaved);
          setReplay(report);
          window.dispatchEvent(new Event('immich-projects'));
        }
      } catch (reason) {
        if (active) setReplay({ outputs: [], pending: 0, error: String(reason) });
      } finally {
        running = false;
        if (active && next !== undefined) {
          const again = next;
          next = undefined;
          void run(again);
        }
      }
    }
    const resume = () => void run(true);
    const refresh = () => void run(false);
    void run(!timeline.offline);
    window.addEventListener('immich-resume', resume);
    window.addEventListener('immich-pending', refresh);
    return () => {
      active = false;
      window.removeEventListener('immich-resume', resume);
      window.removeEventListener('immich-pending', refresh);
    };
  }, [scope, timeline, filtered, applySaved]);

  const problem = replay?.error || timeline?.connectionError;
  // Compare calendar dates without shifting capture days on time zone or DST changes.
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const dayLabel = useMemo(() => dayLabels(i18n.language, today), [i18n.language, today]);
  const hashes = useMemo(() => {
    const keys = new Set(Object.values(local?.checksums ?? {}));
    for (const photo of photos ?? result.items) if (photo.checksum) keys.add(photo.checksum);
    return [...keys];
  }, [local?.checksums, photos, result.items]);
  const names = useMemo(() => Array.from(local?.devices?.values() ?? [], (device) => device.name), [local?.devices]);
  const catalog = usePhotoMatches(timeline, hashes, names);
  const items = useMemo(() => {
    const merged = mergeGallery(
      local?.images ?? [],
      local?.checksums ?? {},
      archive.visible(photos ?? result.items, view),
      stacks,
      local?.cached,
      local?.unavailable,
      local?.devices,
      archive.project(catalog),
      filtered,
      collection,
    );
    return local?.select ? local.select(merged) : merged;
  }, [
    catalog,
    collection,
    filtered,
    local?.select,
    local?.devices,
    local?.images,
    local?.checksums,
    local?.cached,
    local?.unavailable,
    result.items,
    photos,
    view,
    archive,
    stacks,
  ]);
  const days = useMemo(() => (search?.kind === 'smart' ? new Map([['', items]]) : groupDays(items)), [items, search]);
  const selection = useImmichSelection(days, grid, local);
  const viewport = useGalleryViewport(grid, days, columns, pinch, selection.hideControls);
  const { range, direction, rows } = viewport;
  const showTimeRail = !selection.selecting && months.length > 1;
  useEffect(() => {
    const windowRows = range(0, hashScreens);
    if (direction < 0) windowRows.reverse();
    return preparePlaceholders(
      windowRows.flatMap((row) => row.photos.map((item) => (displayLocal(item) ? null : item.remote?.thumbhash))),
    );
  }, [range, direction]);
  const offline = timeline?.offline;
  useEffect(() => {
    if (!rows.length) return;
    // Mounted canvases already cover one screen on each side. Fetch the next two without decoding.
    const extra = range(1, 3).filter((row) => row.top < rows[0].top || row.top > rows[rows.length - 1].top);
    if (direction < 0) extra.reverse();
    const requests: ReturnType<typeof acquireThumbnail>[] = [];
    for (const row of extra) {
      for (const item of row.photos) {
        if (
          item.remote &&
          !displayLocal(item) &&
          !local?.editPreviews?.has(item.key) &&
          !(local?.scanning && item.remote.checksum)
        ) {
          const { id, version } = item.remote;
          requests.push(acquireThumbnail({ scope, assetId: id, version, offline }, 'ahead'));
        }
      }
    }
    return () => requests.forEach((request) => request.release?.());
  }, [scope, range, direction, rows, local?.scanning, local?.editPreviews, offline]);
  useEffect(() => {
    if (!photos && result.more && !failed && !busy && viewport.nearEnd) void load(result.month, result.page + 1);
  }, [result, failed, busy, load, viewport.nearEnd, photos]);

  useLayoutEffect(() => {
    const month = pendingMonth.current;
    if (month === null) return;
    if (!month || !viewport.jump(month)) grid.current!.scrollTop = 0;
    pendingMonth.current = null;
  }, [result, viewport.jump]);

  function jump(index: number) {
    const month = months[index];
    if (result.items.some((item) => item.fileCreatedAt?.startsWith(month)) && viewport.jump(month)) {
      generation.current++;
      setBusy(false);
      setFailed(undefined);
    } else void load(month, 1);
  }

  const reportFailure = useEffectEvent(() => local?.failed());
  useEffect(() => {
    if (!grid.current || !local?.images?.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const paths = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => Number(outsideGrid(a)) - Number(outsideGrid(b)))
          .map((entry) => entry.target.getAttribute('data-path')!);
        if (paths.length) void invoke('update_thumbnail_queue', { paths }).catch(() => reportFailure());
      },
      { root: grid.current, rootMargin: thumbnailMargin },
    );
    grid.current.querySelectorAll('[data-path]').forEach((button) => observer.observe(button));
    return () => observer.disconnect();
  }, [viewport.rows, local?.images]);

  return (
    <ArchiveView.Provider value={view}>
      <ImmichViewer
        items={items}
        grid={grid}
        page={pageItems}
        loadNext={() => {
          if (!photos && result.more && !failed && !busy) void load(result.month, result.page + 1);
        }}
        openLocal={local?.open}
        reveal={viewport.reveal}
        visit={local?.viewer}
        tools={local}
        albumId={albumId}
        offline={offline}
        localPreview={local?.preview}
        editPreviews={local?.editPreviews}
        stacks={stacks}
        scope={scope}
        onSaved={applySaved}
      >
        {(open, viewing) => (
          <>
            <div inert={local?.inert} className="relative flex h-full flex-col">
              {selection.header}
              <div
                ref={grid}
                onTouchStart={zoom}
                onTouchMove={zoom}
                onTouchEnd={zoom}
                onTouchCancel={zoom}
                className="relative min-h-0 flex-1 touch-pan-y overflow-y-auto [overflow-anchor:none]"
                onScroll={viewport.measure}
              >
                {!selection.selecting && header}
                {timeline?.offline && (
                  <div role="status" className="px-4 py-1 text-sm text-accent">
                    {t('immich.sync.offline')}
                  </div>
                )}
                {!filtered && (problem || !!replay?.pending) && (
                  <button
                    className="min-h-touch px-4 text-sm text-accent"
                    onClick={() => window.dispatchEvent(new Event('immich-retry'))}
                  >
                    {!!replay?.pending && t('immich.sync.pending', { number: replay.pending }) + ' · '}
                    {problem && t(syncError(problem) ?? connectionError(problem)) + ' · '}
                    {t('ui.errors.retry')}
                  </button>
                )}
                {failed && (
                  <button className="min-h-touch text-accent" onClick={() => void load(failed.month, failed.page)}>
                    {t(failed.message)} · {t('ui.errors.retry')}
                  </button>
                )}
                {local && <div inert={selection.selecting}>{!selection.hideControls && local.toolbar}</div>}
                {(photos || (collection && !result.more && !failed)) && !items.length && !local?.scanning && (
                  <div className="grid justify-items-center gap-3 px-8 py-16 text-center">
                    <Images className="text-muted" size={40} />
                    <h2 className="text-[1.06rem] font-semibold">{t('mobile.emptyCollection.title')}</h2>
                    <p className="text-sm text-muted">{t('mobile.emptyCollection.hint')}</p>
                  </div>
                )}
                {!photos && !collection && !items.length && !result.more && (!local || local.images) && (
                  <p className="p-gutter text-muted">
                    {t(
                      search
                        ? 'library.search.noResults'
                        : albumId
                          ? 'library.grid.emptyAlbum'
                          : 'library.grid.emptyViews.all',
                    )}
                  </p>
                )}
                <div ref={viewport.body} className="relative" style={{ height: viewport.height }}>
                  {viewport.rows.map(({ top, day, photos, heading }) => (
                    <div
                      className="absolute inset-x-0"
                      style={{ top }}
                      key={photos[0].key}
                      data-month={day.slice(0, 7)}
                    >
                      {heading && (
                        <h2
                          style={{ height: headingHeight }}
                          className="flex items-center px-gutter pt-1 text-[0.875rem] font-semibold"
                        >
                          {dayLabel(day)}
                        </h2>
                      )}
                      <div
                        className="grid gap-[2px]"
                        style={{ gridTemplateColumns: `repeat(${viewport.columns},minmax(0,1fr))` }}
                      >
                        {photos.map((item) => {
                          const { key, cloud, remote: photo } = item;
                          const image = displayLocal(item);
                          const project = edits.get(image?.path ?? key) ?? edits.get(key);
                          return (
                            <div
                              className="relative aspect-square select-none [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]"
                              key={key}
                              data-key={key}
                              data-remote={photo?.id}
                              data-selectable={selection.selectionKey(item)}
                            >
                              <div inert={selection.selecting} aria-hidden={selection.selecting}>
                                {image
                                  ? local?.tile(image)
                                  : photo && (
                                      <button
                                        className="block w-full"
                                        aria-label={photo.originalFileName}
                                        onClick={() => open(photo)}
                                      >
                                        {local?.editPreviews?.has(key) ? (
                                          <img
                                            className="aspect-square size-full object-cover"
                                            alt=""
                                            src={local.editPreviews.get(key)}
                                          />
                                        ) : (
                                          <Thumbnail
                                            defer={local?.scanning && !!photo.checksum}
                                            offline={offline}
                                            scope={scope}
                                            photo={photo}
                                            priority={viewport.priority(top, heading)}
                                          />
                                        )}
                                      </button>
                                    )}
                              </div>
                              {project?.preview && <EditedTile frame={project.preview} />}
                              {timeline && !cloud && image && (
                                <CloudOff
                                  aria-label={t('mobile.selection.localOnly')}
                                  role="img"
                                  size={23}
                                  className="pointer-events-none absolute start-[5px] bottom-[5px] rounded bg-black/75 p-1 text-white"
                                />
                              )}
                              {selection.tile(item)}
                              {photo && !selection.selecting && stacks.has(photo.id) && (
                                <button
                                  aria-label={t('mobile.versions.stack')}
                                  className="absolute end-0 top-0 icon-button"
                                  data-stack
                                  onClick={() => open(photo, true)}
                                >
                                  <Layers size={23} className="rounded bg-black/60 p-0.5 text-white" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              {busy && (
                <LoaderCircle className="pointer-events-none absolute bottom-4 left-1/2 animate-spin text-accent" />
              )}
              {!viewing && (
                <ActionNotices selection>
                  <ArchiveFeedback />
                  {rejected.length > 0 && (
                    <ActionFeedback message={t('mobile.actions.failed')} error failed={rejected} />
                  )}
                </ActionNotices>
              )}
              {selection.actions(scope, offline, albumId)}
              {showTimeRail && <TimeRail grid={grid} months={months} visibleMonth={viewport.month ?? ''} jump={jump} />}
            </div>
          </>
        )}
      </ImmichViewer>
    </ArchiveView.Provider>
  );
}

function TimeRail({
  grid,
  months,
  visibleMonth,
  jump,
}: {
  grid: RefObject<HTMLDivElement | null>;
  months: string[];
  visibleMonth: string;
  jump: (index: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const [drag, setDrag] = useState<number>();
  const [visible, setVisible] = useState(true);
  const dragging = drag !== undefined;
  useEffect(() => {
    const node = grid.current;
    if (!node || dragging) return;
    let timer: number;
    function show() {
      setVisible(true);
      clearTimeout(timer);
      timer = window.setTimeout(() => setVisible(false), 1500);
    }
    show();
    // A jump to the oldest month can leave too few photos to scroll.
    const events = ['scroll', 'touchmove', 'wheel'];
    for (const event of events) node.addEventListener(event, show, { passive: true });
    return () => {
      for (const event of events) node.removeEventListener(event, show);
      clearTimeout(timer);
    };
  }, [grid, dragging]);

  const selected = drag ?? Math.max(0, months.indexOf(visibleMonth));
  const monthLabel =
    months[selected] &&
    new Date(months[selected] + '-01T00:00:00Z').toLocaleDateString(i18n.language, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  return (
    <>
      {drag !== undefined && (
        <output
          className="pointer-events-none absolute right-11 rounded-control bg-sheet/95 px-4 py-2 text-sm text-accent"
          style={{ top: `${5 + (80 * selected) / (months.length - 1)}%` }}
        >
          {monthLabel}
        </output>
      )}
      <input
        type="range"
        dir="ltr"
        aria-label={t('immich.section.timeline')}
        aria-valuetext={monthLabel}
        className={clsx(
          'time-rail slider-input absolute top-[5%] right-0 h-[90%] w-touch touch-none appearance-none pl-6 [writing-mode:vertical-lr]',
          'focus-visible:pointer-events-auto focus-visible:opacity-100 motion-safe:transition-opacity',
          dragging ? 'opacity-100' : visible ? 'opacity-60' : 'pointer-events-none opacity-0',
        )}
        min={0}
        max={months.length - 1}
        value={selected}
        onPointerDown={() => setDrag(selected)}
        onPointerUp={(event) => {
          setDrag(undefined);
          jump(event.currentTarget.valueAsNumber);
        }}
        onPointerCancel={() => setDrag(undefined)}
        onChange={(event) =>
          drag === undefined ? jump(event.currentTarget.valueAsNumber) : setDrag(event.currentTarget.valueAsNumber)
        }
      />
    </>
  );
}

export type ConnectionError =
  | 'mobile.discovery.unavailable'
  | 'immich.section.error'
  | `mobile.connection.${'unauthorized' | 'forbidden' | 'storage' | 'version'}`;

export function connectionError(reason: unknown): ConnectionError {
  switch (reason) {
    case 'unavailable':
      return 'mobile.discovery.unavailable';
    case 'unauthorized':
    case 'forbidden':
    case 'storage':
    case 'version':
      return `mobile.connection.${reason}`;
    default:
      return 'immich.section.error';
  }
}

function EditedTile({ frame }: { frame: Blob }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string>();
  useLayoutEffect(() => {
    const src = URL.createObjectURL(frame);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [frame]);
  return (
    <div className="pointer-events-none absolute inset-0 bg-control">
      <img className="size-full object-cover" alt="" src={url} />
      <SlidersHorizontal
        role="img"
        aria-label={t('mobile.viewer.edited')}
        size={23}
        className="absolute end-1 bottom-1 rounded bg-black/75 p-1 text-white"
      />
    </div>
  );
}
