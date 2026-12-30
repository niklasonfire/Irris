import { type RefObject, useEffectEvent, useLayoutEffect, useMemo, useState } from 'react';
import type { Photo } from './ImmichThumbnail';

interface Range {
  start: string;
  before?: Set<string>;
}

export function useSelectionGesture(
  grid: RefObject<HTMLDivElement | null>,
  photos: Photo[],
  picked: Set<string> | undefined,
  setPicked: (next?: Set<string>) => void,
  disabled: boolean,
) {
  const [entering, setEntering] = useState(false);
  const positions = useMemo(() => new Map(photos.map(({ id }, index) => [id, index])), [photos]);
  const currentPicks = useEffectEvent(() => picked);
  const begin = useEffectEvent((start: string) => {
    if (!positions.has(start)) return;
    // Keep the gallery controls in place until release so the grid stays under the finger.
    setEntering(!picked);
    return { start, before: picked };
  });
  const select = useEffectEvent(({ start, before }: Range, end: string) => {
    const a = positions.get(start);
    const b = positions.get(end);
    if (a === undefined || b === undefined) return;
    // Always reconstruct from the original picks, including when reversing past the start.
    const next = new Set(before);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
      if (before?.has(start)) next.delete(photos[i].id);
      else next.add(photos[i].id);
    }
    setPicked(next);
  });

  useLayoutEffect(() => {
    if (disabled) return;
    const node = grid.current!;
    let finish: ((cancel?: boolean) => void) | undefined;

    function keyboard(event: KeyboardEvent) {
      if (!event.shiftKey || event.key !== ' ' || event.repeat) return;
      const target = event.target as HTMLElement;
      const tile = target.closest<HTMLElement>('[data-selectable]');
      const id = tile?.dataset.selectable;
      if (!id || target.closest('[data-stack]')) return;
      event.preventDefault();
      select({ start: id, before: currentPicks() }, id);
      requestAnimationFrame(() =>
        tile.querySelector<HTMLElement>('button[aria-pressed]')?.focus({ preventScroll: true }),
      );
    }

    function start(event: TouchEvent) {
      finish?.(true);
      const target = event.target as HTMLElement;
      const id = target.closest<HTMLElement>('[data-selectable]')?.dataset.selectable;
      if (!id || event.touches.length !== 1 || target.closest('[data-stack]')) return;

      const { clientX, clientY } = event.touches[0];
      const controller = new AbortController();
      const { signal } = controller;
      let range: Range | undefined;
      let last = id;
      let frame = 0;
      let previous = 0;
      const timer = window.setTimeout(() => {
        range = begin(id);
        if (range) select(range, id);
      }, 420);

      finish = (cancel = false) => {
        controller.abort();
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        finish = undefined;
        if (range) {
          setEntering(false);
          if (cancel) setPicked(range.before);
        }
      };
      function move(e: TouchEvent) {
        const { clientX: x, clientY: y } = e.touches[0];
        if (!range) {
          if (Math.hypot(x - clientX, y - clientY) > 9) finish?.();
          return;
        }
        if (e.cancelable) e.preventDefault();
        cancelAnimationFrame(frame);
        track(x, y, performance.now());
      }
      function track(x: number, y: number, now: number) {
        if (!range) return;
        const { top, bottom } = node.getBoundingClientRect();
        const edge = 36;
        const direction = Math.max(0, y - bottom + edge) - Math.max(0, top + edge - y);
        if (direction) {
          const speed = Math.max(-1, Math.min(1, direction / edge)) * 0.6;
          node.scrollTop += speed * Math.max(0, Math.min(now - previous, 32));
          frame = requestAnimationFrame((time) => track(x, y, time));
        }
        previous = now;
        const tile = document
          .elementFromPoint(x, Math.max(top + 2, Math.min(bottom - 2, y)))
          ?.closest<HTMLElement>('[data-selectable]');
        const end = tile?.dataset.selectable;
        if (end && end !== last && node.contains(tile)) {
          last = end;
          select(range, end);
        }
      }

      // The starting tile can be unmounted by the virtual grid before the finger lifts.
      target.addEventListener('touchmove', move, { passive: false, signal });
      target.addEventListener(
        'touchend',
        (e) => {
          if (range && e.cancelable) e.preventDefault();
          finish?.();
        },
        { signal },
      );
      window.addEventListener(
        'touchstart',
        (e) => {
          if (e.touches.length > 1) finish?.(true);
        },
        { signal },
      );
      target.addEventListener('touchcancel', () => finish?.(true), { signal });
      target.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    }
    const stop = () => finish?.();
    node.addEventListener('keydown', keyboard);
    node.addEventListener('touchstart', start);
    window.addEventListener('mobile-back', stop);
    window.addEventListener('blur', stop);
    return () => {
      stop();
      node.removeEventListener('keydown', keyboard);
      node.removeEventListener('touchstart', start);
      window.removeEventListener('mobile-back', stop);
      window.removeEventListener('blur', stop);
    };
  }, [grid, disabled, setPicked]);
  return entering;
}
