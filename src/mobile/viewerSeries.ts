import type { GalleryItem } from './gallery';
import type { Photo } from './ImmichThumbnail';

export interface Series {
  copies: string[];
  items: GalleryItem[];
  index: number;
  replacement?: GalleryItem;
}

// Keep copy identities, never frozen permissions or frozen gallery objects.
// When two slots coalesce, retain the position of the copy being viewed.
export function browse(previous: Series | undefined, items: GalleryItem[], current: string, page?: Photo[]): Series {
  const identities = new Map<string, GalleryItem>();
  for (const item of items) {
    identities.set(item.key, item);
    if (item.remote) identities.set(item.remote.id, item);
    if (item.local) identities.set(item.local.path, item);
    for (const copy of item.copies ?? []) identities.set(copy.path, item);
  }
  const active = identities.get(current);
  const preferred = (item: GalleryItem) => (!item.memberOnly && item.local?.path) || item.key;
  const order = previous ? previous.copies.slice() : items.map((item) => (item === active ? current : preferred(item)));
  if (previous && page) {
    for (const photo of page) {
      const item = identities.get(photo.id);
      if (item) order.push(preferred(item));
    }
  }
  const seen = new Set<GalleryItem>();
  const series: Series = { items: [], copies: [], index: -1 };
  let removed = -1;
  for (const id of order) {
    const item = identities.get(id);
    if (!item) {
      if (id === current) removed = series.items.length;
      continue;
    }
    if (seen.has(item) || (item === active && id !== current && order.includes(current))) continue;
    seen.add(item);
    if (item === active) series.index = series.items.length;
    series.items.push(item);
    series.copies.push(item === active ? current : id);
  }
  if (removed >= 0) series.replacement = series.items[removed] ?? series.items[removed - 1];
  return series;
}
