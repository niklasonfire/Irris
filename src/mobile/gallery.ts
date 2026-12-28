import type { ImageFile } from '@rapidraw/types/library';
import type { Photo } from './ImmichThumbnail';
import type { Saved } from './ImmichViewer';

export interface CachedMatches {
  scope: string;
  matches: Set<string>;
}

export function offlineMatches(session?: { offline: boolean; scope: string }, cached?: CachedMatches) {
  return session?.offline && session.scope === cached?.scope ? cached.matches : undefined;
}

export interface GalleryItem {
  key: string;
  cloud: boolean;
  fileCreatedAt: string | null;
  local?: ImageFile;
  remote?: Photo;
}

export function mergeGallery(
  locals: ImageFile[],
  checksums: Record<string, string>,
  photos: Photo[],
  stacks = new Map<string, Saved>(),
  cached = new Set<string>(),
): GalleryItem[] {
  const items = new Map<string, GalleryItem>();
  const byChecksum = new Map<string, GalleryItem>();
  const originals = new Set<string>();
  const confirmed = new Set(cached);
  for (const stack of new Set(stacks.values())) {
    for (const hash of stack.checksums ?? []) confirmed.add(hash);
  }
  for (const photo of photos) {
    const stack = stacks.get(photo.id);
    // Keep the first matching asset in timeline or search order. Stacks have independent edits.
    if (!stack && photo.checksum) {
      if (originals.has(photo.checksum)) continue;
      originals.add(photo.checksum);
    }
    const remote = stack?.cover ?? photo;
    let item = items.get(remote.id);
    if (!item) {
      item = { key: remote.id, cloud: true, remote, fileCreatedAt: remote.fileCreatedAt };
      items.set(remote.id, item);
    }
    for (const hash of stack?.checksums ?? []) byChecksum.set(hash, item);
    if (photo.checksum) byChecksum.set(photo.checksum, item);
    if (remote.checksum) byChecksum.set(remote.checksum, item);
  }
  // Keep independent sidecars and virtual edits addressable, even for byte-identical originals.
  const seen = new Set<string>();
  for (const local of locals) {
    const checksum = !local.is_virtual_copy && checksums[local.path];
    if (checksum) {
      if (!local.is_edited && seen.has(checksum)) continue;
      seen.add(checksum);
    }
    const hit = checksum && byChecksum.get(checksum);
    if (hit && !hit.local) {
      hit.local = local;
      continue;
    }
    const fileCreatedAt = new Date(local.modified * 1000).toISOString();
    items.set(local.path, {
      key: local.path,
      cloud: !!hit || (!!checksum && confirmed.has(checksum)),
      fileCreatedAt,
      local,
    });
  }
  const result = Array.from(items.values());
  // Preserve Immich's relevance order in filtered views.
  if (locals.length) result.sort((a, b) => (b.fileCreatedAt ?? '').localeCompare(a.fileCreatedAt ?? ''));
  return result;
}
