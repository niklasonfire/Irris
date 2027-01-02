import type { DevicePhoto } from './DeviceAlbums';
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
  copies?: ImageFile[];
  remote?: Photo;
  memberOnly?: boolean;
  uncertainMatch?: boolean;
}

// A stack member is selectable for local actions, but cannot stand in for its cover.
export function displayLocal(item: GalleryItem) {
  return item.memberOnly ? undefined : item.local;
}

// Android can redact GPS tags from the stream. Compare capture metadata only
// for unique MediaStore pairs, never for imported edits or stack covers.
function captureMatches(
  devices: ReadonlyMap<string, DevicePhoto>,
  items: Map<string, GalleryItem>,
  stacks: Map<string, Saved>,
) {
  const matches = new Map<string, GalleryItem>();
  if (!devices.size) return matches;
  const key = (name: string, time: number) => Math.floor(time / 1000) + ':' + name.toLowerCase();
  const candidates = new Map<string, GalleryItem | null>();
  for (const item of items.values()) {
    const photo = item.remote;
    if (!photo?.fileCreatedAt || stacks.has(photo.id)) continue;
    const id = key(photo.originalFileName, Date.parse(photo.fileCreatedAt));
    candidates.set(id, candidates.has(id) ? null : item);
  }
  const unique = new Map<string, string | null>();
  for (const [path, device] of devices) {
    if (!device.taken) continue;
    const id = key(device.name, device.taken);
    unique.set(id, unique.has(id) ? null : path);
  }
  for (const [id, path] of unique) {
    const item = candidates.get(id);
    if (!path || !item?.remote) continue;
    const device = devices.get(path)!;
    const { width: w, height: h } = item.remote;
    if (w && h && device.width && device.height) {
      if (!(w === device.width && h === device.height) && !(w === device.height && h === device.width)) continue;
    } else if (!/\d{8}[_-]?\d{6}/.test(device.name)) continue;
    matches.set(path, item);
  }
  return matches;
}

export function mergeGallery(
  locals: ImageFile[],
  checksums: Record<string, string>,
  photos: Photo[],
  stacks = new Map<string, Saved>(),
  cached = new Set<string>(),
  unavailable = new Set<string>(),
  devices: ReadonlyMap<string, DevicePhoto> = new Map(),
): GalleryItem[] {
  const items = new Map<string, GalleryItem>();
  const byChecksum = new Map<string, GalleryItem>();
  const originals = new Set<string>();
  const ambiguous = new Set<string>();
  function match(hash: string, item: GalleryItem) {
    const previous = byChecksum.get(hash);
    if (previous && previous !== item) ambiguous.add(hash);
    byChecksum.set(hash, item);
  }
  const confirmed = new Set(cached);
  for (const stack of new Set(stacks.values())) {
    for (const hash of stack.checksums ?? []) confirmed.add(hash);
  }
  for (const photo of photos) {
    const stack = stacks.get(photo.id);
    // Keep the first matching asset in timeline or search order. Stacks have independent edits.
    if (!stack && photo.checksum) {
      if (originals.has(photo.checksum)) {
        if (byChecksum.get(photo.checksum)?.key !== photo.id) ambiguous.add(photo.checksum);
        continue;
      }
      originals.add(photo.checksum);
    }
    const remote = stack?.cover ?? photo;
    let item = items.get(remote.id);
    if (!item) {
      item = { key: remote.id, cloud: true, remote, fileCreatedAt: remote.fileCreatedAt };
      items.set(remote.id, item);
    }
    for (const hash of stack?.checksums ?? []) match(hash, item);
    if (photo.checksum) match(photo.checksum, item);
    if (remote.checksum) match(remote.checksum, item);
  }
  // Keep independent sidecars and virtual edits addressable, even for byte-identical originals.
  const captures = captureMatches(devices, items, stacks);
  const reserved = new Set<GalleryItem>();
  if (captures.size)
    for (const local of locals) {
      const exact = byChecksum.get(checksums[local.path]);
      if (exact && !local.is_virtual_copy && !local.is_edited) reserved.add(exact);
    }
  const copies = new Map<string, ImageFile[]>();
  for (const local of locals) {
    const checksum = !local.is_virtual_copy && checksums[local.path];
    const exact = checksum && byChecksum.get(checksum);
    const candidate =
      !local.is_virtual_copy && !(checksum && devices.get(local.path)?.original) && captures.get(local.path);
    const hit = exact || (candidate && !reserved.has(candidate) && candidate);
    if (hit && (local.is_offline || unavailable.has(local.path)) && !local.is_edited) continue;
    const group = [local];
    if (checksum && !local.is_edited) {
      const known = copies.get(checksum);
      if (known) {
        known.push(local);
        continue;
      }
      copies.set(checksum, group);
    }
    if (hit && !local.is_edited) {
      if (!hit.local || hit.remote?.checksum === checksum) {
        hit.local = local;
        hit.copies = group;
        hit.memberOnly = !!exact && hit.remote?.checksum !== checksum;
        // A provisional camera match or duplicate original can identify a tile without identifying a write target.
        hit.uncertainMatch = !hit.memberOnly && (!checksum || ambiguous.has(checksum));
      }
      continue;
    }
    const fileCreatedAt = new Date(local.modified * 1000).toISOString();
    items.set(local.path, {
      key: local.path,
      copies: group,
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

export function localOriginals(images: ImageFile[], checksums: Record<string, string>, unavailable: Set<string>) {
  const paths = new Map<string, string>();
  for (const image of images) {
    if (image.is_edited || image.is_virtual_copy || image.is_offline || unavailable.has(image.path)) continue;
    const hash = checksums[image.path];
    if (hash && !paths.has(hash)) paths.set(hash, image.path);
  }
  return paths;
}
