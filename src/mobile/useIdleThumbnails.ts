import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import type { ImageFile } from '@rapidraw/types/library';
import { localOriginals } from './gallery';
import { fillThumbnails } from './idleThumbnails';
import { acquireThumbnail } from './thumbnailQueue';
import type { Timeline } from './ImmichLibrary';

export function useIdleThumbnails(
  timeline: Timeline | undefined,
  images: ImageFile[] | undefined,
  checksums: Record<string, string>,
  unavailable: Set<string>,
  scanning: boolean,
) {
  const scope = timeline?.offline ? undefined : timeline?.scope;
  const [indexed, setIndexed] = useState<string>();
  useEffect(() => {
    setIndexed(undefined);
    function updated(event: Event) {
      if ((event as CustomEvent).detail?.complete) setIndexed(scope);
    }
    window.addEventListener('immich-indexed', updated);
    return () => window.removeEventListener('immich-indexed', updated);
  }, [scope]);

  useEffect(() => {
    if (!scope || scope !== indexed || !images || scanning) return;
    let run: AbortController | undefined;
    let timer: number;
    function stop() {
      window.clearTimeout(timer);
      run?.abort();
    }
    function restart() {
      stop();
      if (document.hidden) return;
      timer = window.setTimeout(() => {
        run = new AbortController();
        const { signal } = run;
        void invoke<boolean>('mobile_immich_idle_start', { scope })
          .then((allowed) => {
            if (allowed && !signal.aborted) {
              const local = new Set(localOriginals(images!, checksums, unavailable).keys());
              return fillThumbnails(scope!, local, signal, acquireThumbnail);
            }
          })
          .catch(() => {}); // Retry on the next foreground or network change.
      }, 750);
    }
    restart();
    window.addEventListener('irris-network', restart);
    document.addEventListener('visibilitychange', restart);
    return () => {
      stop();
      window.removeEventListener('irris-network', restart);
      document.removeEventListener('visibilitychange', restart);
    };
  }, [scope, indexed, images, checksums, unavailable, scanning]);
}
