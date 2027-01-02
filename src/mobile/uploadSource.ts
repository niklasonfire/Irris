import { v4 as uuid } from 'uuid';
import { invoke } from '@tauri-apps/api/core';

export type UploadSource = { tree: string; name: string; card: boolean; volume?: string };
export type UploadCard = { volume: string; sources: UploadSource[] };
export type SourceFile = {
  path: string;
  folder: string;
  name: string;
  size?: number;
  checksum?: string;
  existing?: boolean | null;
  blocked?: boolean;
  unreadable?: boolean;
};

export function pickUploadSource(volume?: string) {
  return invoke<UploadSource | null>('mobile_pick_upload_source', { volume });
}

export async function* sourceFiles({ tree }: UploadSource): AsyncGenerator<SourceFile[]> {
  const scan = uuid();
  let next = false;
  try {
    do {
      const page: { files: SourceFile[]; more: boolean } = await invoke('mobile_upload_files', { tree, scan, next });
      next = page.more;
      yield page.files;
    } while (next);
  } finally {
    if (next) await invoke('mobile_upload_files', { tree, scan, next, close: true }).catch(() => {});
  }
}

export async function sourceThumbnail(path: string) {
  const image = await invoke<string>('mobile_source_thumbnail', { path });
  return 'data:image/jpeg;base64,' + image;
}

export type SourceFormat = 'all' | 'raw' | 'jpeg';
type SourcePair = { key: string; raw?: SourceFile; jpeg?: SourceFile };

export function sourcePairs(files: SourceFile[]) {
  // Pair across provider pages, preserving the first occurrence and keeping
  // extra variants of the same format as separate, selectable originals.
  const groups = new Map<string, SourcePair[]>();
  const pairs: SourcePair[] = [];
  for (const file of files) {
    const key = JSON.stringify([file.folder, file.name.slice(0, file.name.lastIndexOf('.')).toLowerCase()]);
    const format = /\.jpe?g$/i.test(file.name) ? 'jpeg' : 'raw';
    const group = groups.get(key) ?? [];
    let pair = group.find((pair) => !pair[format]);
    if (!pair) {
      pair = { key: file.path };
      group.push(pair);
      groups.set(key, group);
      pairs.push(pair);
    }
    pair[format] = file;
  }
  return pairs;
}

export async function checkSourceFile(file: SourceFile, scope: string, online: boolean): Promise<SourceFile> {
  const result = await invoke<{ checksum: string; existing: boolean | null; size: number }>(
    'mobile_immich_check_source',
    { scope, path: file.path, online },
  );
  if (!/^[0-9a-f]{40}$/.test(result.checksum)) throw new Error('source');
  return { ...file, ...result };
}

// A server upload check is useful positive evidence only after native verification.
// The account catalog can also supply evidence offline or block a trashed original.
export async function checkSourceBatch(files: SourceFile[], scope: string, online: boolean) {
  const checked: SourceFile[] = await Promise.all(
    files.map((file) => checkSourceFile(file, scope, online).catch(() => ({ ...file, unreadable: true }))),
  );
  const checksums = checked.flatMap((file) => file.checksum ?? []);
  if (!checksums.length) return checked;
  const evidence = await invoke<import('./gallery').CatalogEvidence>('mobile_immich_matches', {
    scope,
    checksums,
    names: [],
  }).catch(() => undefined);
  if (!Array.isArray(evidence?.copies)) return checked;
  return checked.map((file) => {
    if (!file.checksum) return file;
    const matches = evidence.copies.filter((copy) => copy.checksum === file.checksum && copy.owned);
    const verified = matches.some((copy) => !copy.edited && (copy.state === 'timeline' || copy.state === 'archive'));
    return { ...file, existing: verified ? true : file.existing, blocked: !verified && matches.length > 0 };
  });
}
