import { type RefObject, useEffectEvent, useLayoutEffect, useMemo, useState } from 'react';

interface Range {
  start: string;
  before?: Set<string>;
}

function selectableTile(target: EventTarget | null) {
  if (!(target instanceof Element) || target.closest('[data-stack]')) return;
  return target.closest<HTMLElement>('[data-selectable]');
}

export function useSelectionGesture(
  grid: RefObject<HTMLDivElement | null>,
  aliases: string[][],
  picked: Set<string> | undefined,
  setPicked: (next?: Set<string>) => void,
) {
  const [entering, setEntering] = useState(false);
  const positions = useMemo(() => {
    const map = new Map<string, number>();
    aliases.forEach((group, i) => group.forEach((key) => map.set(key, i)));
    return map;
  }, [aliases]);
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
    const subtract = aliases[a].some((key) => before?.has(key));
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
      const group = aliases[i];
      if (subtract) for (const key of group) next.delete(key);
      // Preserve the copy under the finger when a tentative tile later splits.
      else if (!group.some((key) => before?.has(key))) next.add(i === a ? start : group[0]);
    }
    setPicked(next);
  });

  useLayoutEffect(() => {
    const node = grid.current!;
    let finish: ((cancel?: boolean) => void) | undefined;

    function keyboard(event: KeyboardEvent) {
      if (!event.shiftKey || event.key !== ' ' || event.repeat) return;
      const tile = selectableTile(event.target);
      const id = tile?.dataset.selectable;
      if (!id) return;
      event.preventDefault();
      select({ start: id, before: currentPicks() }, id);
      requestAnimationFrame(() =>
        tile.querySelector<HTMLElement>('button[aria-pressed]')?.focus({ preventScroll: true }),
      );
    }

    function start(event: TouchEvent) {
      finish?.(true);
      const target = event.target as HTMLElement;
      const id = selectableTile(target)?.dataset.selectable;
      if (!id || event.touches.length !== 1) return;

      const origin = event.touches[0];
      let finger = origin;
      const controller = new AbortController();
      const { signal } = controller;
      let range: Range | undefined;
      let interrupted = false;
      let last = id;
      let frame = 0;
      let previous = 0;
      const timer = window.setTimeout(() => {
        range = begin(id);
        if (!range) return;
        select(range, id);
        previous = performance.now();
        frame = requestAnimationFrame(track);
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
        if (interrupted) return;
        finger = e.touches[0];
        if (!range) {
          if (Math.hypot(finger.clientX - origin.clientX, finger.clientY - origin.clientY) > 9) finish?.();
          return;
        }
        if (e.cancelable) e.preventDefault();
        cancelAnimationFrame(frame);
        track(performance.now());
      }
      function track(now: number) {
        if (!range) return;
        const { clientY: y } = finger;
        const { top, bottom } = node.getBoundingClientRect();
        const edge = 36;
        const direction = Math.max(0, y - bottom + edge) - Math.max(0, top + edge - y);
        if (direction) {
          const speed = Math.max(-1, Math.min(1, direction / edge)) * 0.6;
          node.scrollTop += speed * Math.max(0, Math.min(now - previous, 32));
          frame = requestAnimationFrame(track);
        }
        previous = now;
        extend(finger.clientX, Math.max(top + 2, Math.min(bottom - 2, y)));
      }

      function extend(x: number, y: number) {
        if (!range) return;
        const tile = selectableTile(document.elementFromPoint(x, y));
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
          if ((range || interrupted) && e.cancelable) e.preventDefault();
          const lift = e.changedTouches[0];
          if (lift) extend(lift.clientX, lift.clientY);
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
      window.addEventListener(
        'blur',
        () => {
          if (!range) return finish?.();
          // Keep the touchend listener to suppress the tap after an interrupted hold.
          interrupted = true;
          cancelAnimationFrame(frame);
          setEntering(false);
          setPicked(range.before);
          range = undefined;
        },
        { signal, once: true },
      );
    }
    const stop = () => finish?.();
    node.addEventListener('keydown', keyboard);
    node.addEventListener('touchstart', start);
    window.addEventListener('mobile-back', stop);
    return () => {
      stop();
      node.removeEventListener('keydown', keyboard);
      node.removeEventListener('touchstart', start);
      window.removeEventListener('mobile-back', stop);
    };
  }, [grid, setPicked]);
  return entering;
}
