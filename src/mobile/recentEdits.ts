import { useEffect, useState } from 'react';
import type { GalleryItem } from './gallery';
import type { Photo } from './ImmichThumbnail';
import type { Saved } from './ImmichViewer';

interface RecentEdit {
  scope: string;
  key: string;
  edited: number;
  photo?: Photo;
  queued?: string;
  localPath?: string;
  trashed?: boolean;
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

export function rememberEdit(path: string, remote?: EditSource) {
  const edit: RecentEdit = {
    scope: remote?.scope ?? '',
    key: remote?.sourceId ?? path,
    photo: remote?.photo,
    edited: Date.now(),
  };
  return change((records) => records.put(edit));
}

// A rendered output replaces its working entry. Future edits of the same
// original must not overwrite previously published versions.
export function rememberVersion({ scope, sourceId, photo }: EditSource, cover?: Photo) {
  const now = Date.now();
  return change((records) => {
    const request = records.get([scope, sourceId]);
    request.onsuccess = () => {
      const current: RecentEdit | undefined = request.result;
      const edited = current?.edited ?? now;
      records.delete([scope, sourceId]);
      if (cover) records.put({ scope, edited, key: 'version:' + cover.id, photo: cover });
      else records.put({ scope, edited, key: 'queued:' + sourceId + ':' + edited, photo, queued: sourceId });
    };
  });
}

// Publishing a local edit links the two locations, without touching its date.
// Keep the device entry usable when signed out or connected to another account.
export function linkLocalEdit(path: string, scope: string, cover: Photo) {
  return change((records) => {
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
    const request = records.index('scope').getAll(scope);
    request.onsuccess = () => apply(request.result, records);
  });
}

export function reconcileVersions(scope: string, outputs: Saved[]) {
  return updateAccount(scope, (entries, records) => {
    const pending = entries.filter((entry) => entry.queued).sort((a, b) => a.edited - b.edited);
    for (const { cover, members } of outputs) {
      const index = pending.findIndex(({ queued }) => members.includes(queued!));
      if (index < 0) continue;
      const [edit] = pending.splice(index, 1);
      records.delete([scope, edit.key]);
      records.put({ scope, edited: edit.edited, key: 'version:' + cover.id, photo: cover });
    }
  });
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
  const published = new Map(
    remote.filter((entry) => entry.localPath && !entry.trashed).map((edit) => [edit.localPath, edit.edited]),
  );
  const seen = new Set<string>();
  return [...local, ...remote]
    .sort((a, b) => b.edited - a.edited)
    .filter((entry) => {
      if (entry.trashed || published.get(entry.key) === entry.edited) return false;
      const id = entry.photo?.id ?? entry.key;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
}

export function useRecentEdits(scope?: string) {
  const [snapshot, setSnapshot] = useState<{ scope?: string; entries: RecentEdit[] }>();
  useEffect(() => {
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
  return snapshot?.scope === scope ? (snapshot?.entries ?? []) : [];
}

export function recentItems(entries: RecentEdit[], items: GalleryItem[]) {
  const byKey = new Map(items.map((item) => [item.key, item]));
  return entries.flatMap(({ key, photo, edited }) => {
    const item = photo ? { key: photo.id, remote: photo, cloud: true } : byKey.get(key);
    if (!item) return [];
    // The grid groups by calendar day. Keep the original capture date on the photo itself.
    const localDate = new Date(edited - new Date(edited).getTimezoneOffset() * 60_000);
    return [{ ...item, fileCreatedAt: localDate.toISOString() }];
  });
}
