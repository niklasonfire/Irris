import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { hashScreens } from './thumbHashes';
interface GridItem {
  key: string;
  local?: { path: string };
  remote?: unknown;
}

const gap = 2;
export const headingHeight = 44;

interface GalleryRow<T> {
  top: number;
  day: string;
  heading: boolean;
  photos: T[];
}

function layoutRows<T extends GridItem>(days: Map<string, T[]>, width: number, columns: number) {
  const edge = (width - gap * (columns - 1)) / columns;
  const rows: GalleryRow<T>[] = [];
  const positions = new Map<string, number>();
  const months = new Map<string, number>();
  let lastRemote = 0;
  let top = 0;
  for (const [day, items] of days) {
    const month = day.slice(0, 7);
    if (!months.has(month)) months.set(month, top);
    for (let start = 0; start < items.length; start += columns) {
      const photos = items.slice(start, start + columns);
      const heading = !!day && start === 0;
      rows.push({ top, day, heading, photos });
      if (heading) top += headingHeight;
      for (const photo of photos) {
        positions.set(photo.key, top);
        if (photo.local) positions.set(photo.local.path, top);
        if (photo.remote) lastRemote = top;
      }
      top += edge + gap;
    }
  }
  return { rows, positions, months, edge, lastRemote, height: top };
}

function rowAt(rows: GalleryRow<unknown>[], y: number) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].top <= y) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

export function useGalleryViewport<T extends GridItem>(
  grid: RefObject<HTMLDivElement | null>,
  days: Map<string, T[]>,
  zoom: number | undefined,
  pinch: RefObject<{ key: string; y: number } | null>,
  hideControls: boolean,
) {
  const body = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, height: 0, top: 0, direction: 1 });
  const measure = useCallback(() => {
    const node = grid.current;
    if (!node?.clientWidth || !body.current) return;
    const top = node.scrollTop - body.current.offsetTop;
    const width = node.clientWidth;
    const height = node.clientHeight;
    setView((old) =>
      old.top === top && old.width === width && old.height === height
        ? old
        : { width, height, top, direction: old.height && top > 0 ? Math.sign(top - old.top) || old.direction : 1 },
    );
  }, [grid]);
  useLayoutEffect(() => {
    const node = grid.current!;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, [grid, measure, days]);

  const columns = zoom ?? (view.width > view.height ? 6 : 3);
  const layout = useMemo(() => layoutRows(days, view.width, columns), [days, view.width, columns]);
  const { rows, months, positions, height, lastRemote, edge } = layout;
  const index = rowAt(rows, view.top);
  const previous = useRef<{ layout: typeof layout; offset: number; screenY: number }>(undefined);
  useLayoutEffect(() => {
    const old = previous.current;
    const node = grid.current!;
    if (!node.clientWidth) return;
    const screenY = node.getBoundingClientRect().top;
    const offset = body.current!.offsetTop;
    if (old && (old.layout !== layout || old.offset !== offset || old.screenY !== screenY)) {
      // The DOM may have scrolled before React receives the next scroll event.
      // Removing controls can already have clamped scrollTop at the last row.
      // Keep its measured position instead of subtracting the lost height twice.
      const current = node.scrollTop - old.offset;
      const top =
        offset < old.offset && node.scrollTop + node.clientHeight >= node.scrollHeight - 1
          ? Math.max(view.top, current)
          : current;
      // Keep the same photo at its screen offset when pages, checksums or column counts change.
      const photo = old.layout.rows[rowAt(old.layout.rows, top)]?.photos[0];
      const key = photo?.local?.path ?? photo?.key;
      const before = old.layout.positions.get(key);
      const after = positions.get(key);
      const focus = pinch.current;
      if (focus && positions.has(focus.key)) {
        node.scrollTop = body.current!.offsetTop + positions.get(focus.key)! - focus.y;
      } else if ((top > 0 || node.scrollTop > 0) && before !== undefined && after !== undefined) {
        node.scrollTop = offset + top + after - before + screenY - old.screenY;
      }
      measure();
    }
    previous.current = { layout, offset, screenY };
  }, [layout, view.top, grid, pinch, positions, measure, hideControls]);

  const range = useCallback(
    (behind: number, ahead: number) => {
      if (!view.height) return [];
      const start = view.top - view.height * (view.direction > 0 ? behind : ahead);
      const end = view.top + view.height * (1 + (view.direction > 0 ? ahead : behind));
      return rows.slice(rowAt(rows, start), rowAt(rows, end) + 1);
    },
    [rows, view],
  );
  const first = rowAt(rows, view.top - view.height);
  const last = rowAt(rows, view.top + view.height * 2);
  const mounted = useMemo(() => (view.height ? rows.slice(first, last + 1) : []), [rows, first, last, view.height]);

  const jump = useCallback(
    (month: string) => {
      const top = months.get(month);
      if (top === undefined) return false;
      grid.current!.scrollTop = body.current!.offsetTop + top;
      measure();
      return true;
    },
    [grid, months, measure],
  );
  const reveal = useCallback(
    (key: string) => {
      const top = positions.get(key);
      if (top === undefined) return;
      const node = grid.current!;
      const y = body.current!.offsetTop + top;
      if (y < node.scrollTop) node.scrollTop = y;
      else if (y + edge > node.scrollTop + node.clientHeight) node.scrollTop = y + edge - node.clientHeight;
    },
    [grid, positions, edge],
  );

  return {
    body,
    columns,
    height,
    rows: mounted,
    range,
    direction: view.direction,
    priority(top: number, heading: boolean): 'visible' | 'ahead' | 'behind' {
      if (heading) top += headingHeight;
      if (top + edge <= view.top) return view.direction < 0 ? 'ahead' : 'behind';
      if (top >= view.top + view.height) return view.direction > 0 ? 'ahead' : 'behind';
      return 'visible';
    },
    month: rows[index]?.day.slice(0, 7),
    nearEnd: view.height > 0 && view.top + view.height * (1 + hashScreens) >= lastRemote,
    jump,
    reveal,
    measure,
  };
}
