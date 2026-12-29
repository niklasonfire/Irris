import { invoke } from '@tauri-apps/api/core';
import type { Photo } from './ImmichThumbnail';
import type { acquireThumbnail } from './thumbnailQueue';

// Read the SQLite timeline in capture order. Keep just one idle subscription
// so foreground work always has capacity, even on a large library.
export async function fillThumbnails(
  scope: string,
  local: ReadonlySet<string>,
  signal: AbortSignal,
  acquire: typeof acquireThumbnail,
) {
  for (let page = 1; !signal.aborted; page++) {
    const { items, more } = await invoke<{ items: Photo[]; more: boolean }>('mobile_immich_page', { scope, page });
    for (const { id, version, checksum } of items) {
      if (signal.aborted) return;
      if (checksum && local.has(checksum)) continue;
      const request = acquire({ scope, assetId: id, version }, 'idle');
      const release = () => request.release?.();
      signal.addEventListener('abort', release);
      const cached = await request.promise;
      signal.removeEventListener('abort', release);
      release();
      if (!cached && !request.missing) return;
    }
    if (!more) return;
  }
}
