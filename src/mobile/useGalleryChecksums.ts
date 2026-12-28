import type { ImageFile } from '@rapidraw/types/library';
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useEffectEvent, useState } from 'react';
import { offlineMatches, type CachedMatches } from './gallery';

export function useGalleryChecksums(
  images: ImageFile[] | undefined,
  timeline: { scope: string; offline: boolean } | undefined,
  onError: () => void,
) {
  const reportFailure = useEffectEvent(onError);
  const [cached, setCached] = useState<CachedMatches>();
  const [checksums, setChecksums] = useState<Record<string, string>>({});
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
      if (active) reportFailure();
    });
    return () => {
      active = false;
    };
  }, [images, scope]);

  return { checksums, cached: offlineMatches(timeline, cached) };
}
