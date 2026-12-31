import { invoke } from '@tauri-apps/api/core';
import type { Collection } from './ImmichArchive';
import type { Photo } from './ImmichThumbnail';

export type PhotoCollection = 'favorites' | 'offline';

export async function* collectionPages(scope: string, collection: Collection | PhotoCollection, offline?: boolean) {
  const seen = new Set<string>();
  for (let page = 1; ; page++) {
    const { items, more } = await invoke<{ items: Photo[]; more: boolean }>('mobile_immich_page', {
      scope,
      page,
      collection,
      offline,
    });
    if (more) {
      // A server ignoring offsets must not keep the library fetching forever.
      const signature = JSON.stringify(items.map(({ id }) => id));
      if (seen.has(signature)) throw new Error('Repeated collection page');
      seen.add(signature);
    }
    yield items;
    if (!more) return;
  }
}
