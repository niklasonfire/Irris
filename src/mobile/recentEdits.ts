import { createContext, useEffect, useMemo, useState } from 'react';
import type { GalleryItem } from './gallery';
import type { ImageFile } from '@rapidraw/types/library';
import type { Photo } from './ImmichThumbnail';
import type { Saved } from './ImmichViewer';

interface RecentEdit {
  scope: string;
  key: string;
  edited: number;
  photo?: Photo;
  queued?: string;
  jobId?: string;
  project?: RecentEdit;
  localPath?: string;
  trashed?: boolean;
  preview?: Blob;
  before?: Blob;
  devicePath?: string;
  framing?: string;
}

export interface EditSource {
  scope: string;
  sourceId: string;
  photo: Photo;
}

const store = 'edits';
const changed = 'irris-edits-changed';
let database: Promise<IDBDatabase> | undefined;
function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('irris-edits', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(store, { keyPath: ['scope', 'key'] }).createIndex('scope', 'scope');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}

async function change(update: (records: IDBObjectStore) => void) {
  try {
    const db = await open();
    const tx = db.transaction(store, 'readwrite', { durability: 'strict' });
    update(tx.objectStore(store));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    window.dispatchEvent(new Event(changed));
  } catch (error) {
    // Failure of the secondary index must never interrupt a sidecar write or Immich sync.
    console.error('Could not update recent edits', error);
  }
}

const discarded = new Set<string>();

export async function discardRecentEdits(scope: string) {
  if (!scope) throw 'changed';
  const db = await open();
  const tx = db.transaction(store, 'readwrite', { durability: 'strict' });
  discarded.add(scope);
  tx.objectStore(store).delete(IDBKeyRange.bound([scope], [scope, []]));
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => {
      discarded.delete(scope);
      reject(tx.error);
    };
  });
  window.dispatchEvent(new Event(changed));
}

export function externalEdit(path: string) {
  return path.includes('/external-edits/');
}

// The Android document working copy goes away on close. Immich's original
// preview also cannot represent an unpublished sidecar. Retain a small JPEG.
async function preview(frame: Blob) {
  const bitmap = await createImageBitmap(frame);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise<Blob | undefined>((resolve) =>
    canvas.toBlob((blob) => resolve(blob ?? undefined), 'image/jpeg', 0.8),
  );
}

export async function rememberEdit(
  path: string,
  remote?: EditSource,
  frame?: Blob,
  devicePath?: string,
  framing?: string,
  before?: Blob,
) {
  const edit: RecentEdit = {
    scope: remote?.scope ?? '',
    key: remote?.sourceId ?? path,
    photo: remote?.photo,
    devicePath,
    framing,
    edited: Date.now(),
  };
  if (before) edit.before = await preview(before).catch(() => undefined);
  if (frame) edit.preview = await preview(frame).catch(() => undefined);
  return change((records) => {
    if (discarded.has(edit.scope)) return;
    const previous = records.get([edit.scope, edit.key]);
    previous.onsuccess = () =>
      records.put({
        ...edit,
        devicePath: edit.devicePath ?? previous.result?.devicePath,
        localPath: previous.result?.localPath,
      });
  });
}

// Only alias an unchanged device project after native checksum and sidecar
// verification. Keep the local entry usable when the account is disconnected.
export function shareDeviceEdit(project: RecentEdit, scope: string, photo: Photo) {
  return change((records) => {
    if (discarded.has(scope)) return;
    const current = records.get(['', project.key]);
    current.onsuccess = () => {
      if (current.result?.edited !== project.edited) return;
      const remote = records.get([scope, photo.id]);
      remote.onsuccess = () => {
        if (!remote.result) records.put({ ...project, scope, photo, localPath: project.key, key: photo.id });
      };
    };
  });
}

// Keep the confirmed project available inside its stack, while the
// publication takes its place in Recently edited.
export async function rememberVersion({ scope, sourceId, photo }: EditSource, cover?: Photo, jobId?: string) {
  const now = Date.now();
  await change((records) => {
    if (discarded.has(scope)) return;
    const request = records.get([scope, sourceId]);
    request.onsuccess = () => {
      const current: RecentEdit | undefined = request.result;
      const edited = current?.edited ?? now;
      records.delete([scope, sourceId]);
      if (cover) records.put({ scope, edited, key: 'version:' + cover.id, photo: cover, project: current });
      else {
        const key = 'queued:' + sourceId + ':' + (jobId ?? edited);
        const previous = records.get([scope, key]);
        previous.onsuccess = () => {
          if (!previous.result || current)
            records.put({ ...current, scope, edited, key, photo, queued: sourceId, jobId });
        };
      }
    };
  });
}

// Publishing a local edit links the two locations, without touching its date.
// Keep the device entry usable when signed out or connected to another account.
export function linkLocalEdit(path: string, scope: string, cover: Photo) {
  return change((records) => {
    if (discarded.has(scope)) return;
    const request = records.get(['', path]);
    request.onsuccess = () => {
      if (request.result)
        records.put({
          scope,
          key: 'version:' + cover.id,
          edited: request.result.edited,
          photo: cover,
          localPath: path,
        });
    };
  });
}

function updateAccount(scope: string, apply: (entries: RecentEdit[], records: IDBObjectStore) => void) {
  return change((records) => {
    if (discarded.has(scope)) return;
    const request = records.index('scope').getAll(scope);
    request.onsuccess = () => apply(request.result, records);
  });
}

export interface Publication {
  scope: string;
  saved: Saved;
  jobId?: string;
  sourceId: string;
}

export async function reconcileVersions(scope: string, outputs: Saved[]) {
  const completed: Publication[] = [];
  await updateAccount(scope, (entries, records) => {
    const pending = entries.filter((entry) => entry.queued).sort((a, b) => a.edited - b.edited);
    const seen = new Set(entries.filter((e) => e.key.startsWith('version:')).map((e) => e.photo?.id));
    for (const saved of outputs) {
      const { cover, members, jobId } = saved;
      if (seen.has(cover.id)) continue;
      const index = pending.findIndex(
        (entry) => members.includes(entry.queued!) && (!entry.jobId || entry.jobId === jobId),
      );
      if (index < 0) continue;
      seen.add(cover.id);
      const [edit] = pending.splice(index, 1);
      const sourceId = edit.queued!;
      const newer = entries.some((e) => (e.key === sourceId || e.queued === sourceId) && e.edited > edit.edited);
      records.delete([scope, edit.key]);
      records.put({
        scope,
        edited: edit.edited,
        key: 'version:' + cover.id,
        photo: cover,
        project: { ...edit, key: sourceId, queued: undefined },
      });
      if (!newer) completed.push({ scope, saved, jobId: edit.jobId, sourceId });
    }
  });
  for (const detail of completed) window.dispatchEvent(new CustomEvent('irris-export-ready', { detail }));
}

async function edits(scope: string) {
  const db = await open();
  return new Promise<RecentEdit[]>((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).index('scope').getAll(scope);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function combine(local: RecentEdit[], remote: RecentEdit[]) {
  const published = new Map<string, number>();
  for (const { localPath, trashed, edited } of remote) {
    if (localPath && !trashed) published.set(localPath, Math.max(published.get(localPath) ?? 0, edited));
  }
  const seen = new Set<string>();
  return [...local, ...remote]
    .sort((a, b) => b.edited - a.edited)
    .filter((entry) => {
      if (entry.trashed || (published.get(entry.key) ?? -1) >= entry.edited) return false;
      const id = entry.photo?.id ?? entry.key;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
}

export const LocalOriginals = createContext<React.RefObject<ReadonlyMap<string, string>> | null>(null);
export const EditPreviews = createContext<ReadonlyMap<string, RecentEdit>>(new Map());

export function useRecentEdits(scope: string | undefined, active: boolean) {
  const [snapshot, setSnapshot] = useState<{ scope?: string; entries: RecentEdit[] }>();
  useEffect(() => {
    if (scope) discarded.delete(scope);
    let generation = 0;
    async function refresh() {
      const request = ++generation;
      const [local, remote] = await Promise.all([edits(''), scope ? edits(scope) : []]);
      if (generation === request) setSnapshot({ scope, entries: combine(local, remote) });
    }
    function moved(event: Event) {
      const { view, photos } = (event as CustomEvent<{ view: string; photos: Photo[] }>).detail;
      if (!scope || (view !== 'all' && view !== 'trash')) return;
      const ids = new Set(photos.map((photo) => photo.id));
      void updateAccount(scope, (entries, records) => {
        for (const entry of entries)
          if (entry.photo && ids.has(entry.photo.id)) records.put({ ...entry, trashed: view === 'all' });
      });
    }
    function load() {
      void refresh().catch((error) => console.error('Could not load recent edits', error));
    }
    load();
    window.addEventListener(changed, load);
    window.addEventListener('immich-moved', moved);
    return () => {
      generation++;
      window.removeEventListener(changed, load);
      window.removeEventListener('immich-moved', moved);
    };
  }, [scope]);
  const entries = snapshot?.scope === scope ? snapshot?.entries : undefined;
  const [previews, setPreviews] = useState(new Map<string, string>());
  useEffect(() => {
    const urls = new Map<string, string>();
    if (active && entries) {
      for (const { key, photo, preview } of entries)
        if (preview) urls.set(photo?.id ?? key, URL.createObjectURL(preview));
    }
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [active, entries]);
  const projects = useMemo(() => {
    const map = new Map<string, RecentEdit>();
    for (const entry of entries ?? []) {
      if (entry.project?.preview && !map.has(entry.project.key)) map.set(entry.project.key, entry.project);
      if (!entry.preview) continue;
      const id = entry.photo?.id ?? entry.key;
      if (!map.has(id)) map.set(id, entry);
      if (entry.devicePath && !map.has(entry.devicePath)) map.set(entry.devicePath, entry);
    }
    return map;
  }, [entries]);
  return { entries: entries ?? [], previews, projects };
}

function absentLocal(path: string): ImageFile {
  return {
    path,
    modified: 0,
    is_edited: true,
    is_offline: true,
    rating: 0,
    flag: null,
    label: null,
    keywords: [],
    from_ai: [],
    is_raw: false,
    needs_ai: false,
  };
}

export function recentItems(entries: RecentEdit[], items: GalleryItem[]) {
  // Keep the sidecar's path as its action target even if a checksum matches.
  // Importing the edit is the only operation that explicitly links both versions.
  const locals = new Map<string, GalleryItem>();
  for (const { local, cloud } of items) {
    if (local) locals.set(local.path, { key: local.path, local, cloud, fileCreatedAt: null });
  }
  return entries.map(({ key, photo, edited }) => {
    const item = photo
      ? { key: photo.id, remote: photo, cloud: true }
      : (locals.get(key) ?? { key, local: absentLocal(key), cloud: false });
    // The grid groups by calendar day. Keep the original capture date on the photo itself.
    const localDate = new Date(edited - new Date(edited).getTimezoneOffset() * 60_000);
    return { ...item, fileCreatedAt: localDate.toISOString() };
  });
}
