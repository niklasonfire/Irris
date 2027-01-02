import { useEffect, useEffectEvent, useState, useLayoutEffect, useSyncExternalStore } from 'react';
import type { Photo } from './ImmichThumbnail';

export function connectionMessage(reason: unknown) {
  switch (reason) {
    case 'unauthorized':
    case 'forbidden':
      return `mobile.connection.${reason}` as const;
    case 'offline':
      return 'mobile.disconnected' as const;
  }
}

// A large selection shouldn't start an unbounded number of requests.
export async function forEachPhoto<T>(photos: T[], work: (photo: T) => Promise<void>) {
  const queue = photos.values();
  async function worker() {
    for (const photo of queue) await work(photo);
  }
  await Promise.all(Array.from({ length: Math.min(4, photos.length) }, worker));
}

// Preserve loaded values when a selection grows. Refresh only after a completed
// write so a reconnect cannot replace local feedback with an older read.
export function usePhotoValues<Status>(
  scope: string,
  photos: Photo[],
  offline: boolean,
  revision: number,
  read: (photo: Photo) => Promise<Status>,
) {
  const [values, setValues] = useState(new Map<string, Status>());
  const [writing, setWriting] = useState(false);
  const load = useEffectEvent(read);
  const [source, setSource] = useState({ scope, offline, revision });
  if (!writing && (source.scope !== scope || source.offline !== offline || source.revision !== revision)) {
    setSource({ scope, offline, revision });
    setValues(new Map());
  }

  useEffect(() => {
    if (writing) return;
    let active = true;
    const missing = photos.filter(({ id }) => !values.has(id));
    if (!missing.length && photos.length === values.size) return;
    const next = new Map<string, Status>();
    for (const { id } of photos) {
      const current = values.get(id);
      if (current !== undefined) next.set(id, current);
    }
    void forEachPhoto(missing, async (photo) => {
      await Promise.resolve();
      if (active) next.set(photo.id, await load(photo));
    }).then(() => {
      if (active) setValues(next);
    });
    return () => {
      active = false;
    };
  }, [scope, photos, offline, values, writing]);

  const reading = photos.some(({ id }) => !values.has(id));
  return { values, setValues, writing, setWriting, reading, busy: writing || reading };
}

const store = 'changes';
let database: Promise<IDBDatabase> | undefined;
function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('irris-immich', 1);
    request.onupgradeneeded = () => {
      const changes = request.result.createObjectStore(store, { keyPath: ['scope', 'action', 'assetId', 'target'] });
      changes.createIndex('status', ['scope', 'action', 'status']);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}

async function lookup<T>(select: (changes: IDBObjectStore) => IDBRequest<T>) {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const request = select(db.transaction(store).objectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

interface Key {
  scope: string;
  action: string;
  assetId: string;
  target: string;
}

export type Pending<T> = Key & {
  status: 'pending';
  value: T;
  previous?: T;
  photo?: Photo;
  attempted?: boolean;
  conflict?: T;
};
type Change<T> =
  | Pending<T>
  | (Key &
      ({ status: 'confirmed'; value: T; synced?: number } | { status: 'rejected'; error: string; unseen?: boolean }));

const discarded = new Set<string>();

export type ReplayFailure = Key & {
  action: 'notice';
  status: 'rejected';
  property: 'rating' | 'album';
  name: string;
  reason: string;
};

export function nextFailure(scope: string) {
  return lookup<ReplayFailure | undefined>((changes) => changes.index('status').get([scope, 'notice', 'rejected']));
}

export async function acknowledgeFailure({ scope, action, assetId, target }: ReplayFailure) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite', { durability: 'strict' });
  tx.objectStore(store).delete([scope, action, assetId, target]);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

async function save<T>(change: Change<T>, failure?: ReplayFailure) {
  const db = await open();
  if (discarded.has(change.scope)) throw 'changed';
  const tx = db.transaction(store, 'readwrite', { durability: 'strict' });
  tx.objectStore(store).put(change);
  // A deleted target will never be read from its viewer again. Preserve
  // feedback separately so a later successful read cannot erase it.
  if (failure) tx.objectStore(store).put(failure);
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => {
      window.dispatchEvent(new CustomEvent('immich-changes', { detail: change.scope }));
      if (failure) window.dispatchEvent(new CustomEvent('immich-failure', { detail: change.scope }));
      resolve();
    };
    tx.onabort = () => reject(tx.error);
  });
}

export async function pendingChanges(scope: string) {
  const groups = await Promise.all(
    ['favorite', 'rating', 'archive', 'album'].map((action) =>
      lookup<Pending<number | boolean>[]>((changes) => changes.index('status').getAll([scope, action, 'pending'])),
    ),
  );
  return groups.flat();
}

export async function discardChanges(scope: string, expected: Awaited<ReturnType<typeof pendingChanges>>) {
  const db = await open();
  const tx = db.transaction(store, 'readwrite', { durability: 'strict' });
  const changes = tx.objectStore(store);
  const range = IDBKeyRange.bound([scope], [scope, []]);
  const rows = changes.getAll(range);
  const sorted = (list: typeof expected) => JSON.stringify(list.map((item) => JSON.stringify(item)).sort());
  let changed = false;
  rows.onsuccess = () => {
    if (sorted(expected) !== sorted(rows.result.filter((item) => item.status === 'pending'))) {
      changed = true;
      tx.abort();
      return;
    }
    discarded.add(scope);
    changes.delete(range);
  };
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => {
      discarded.delete(scope);
      reject(changed ? 'changed' : tx.error);
    };
  });
  if (connected === scope) connected = undefined;
  window.dispatchEvent(new CustomEvent('immich-changes', { detail: scope }));
}

export function usePendingChanges(scope: string) {
  const [work, setWork] = useState<Pending<number | boolean>[]>([]);
  useEffect(() => {
    if (!scope) return;
    let version = 0;
    function refresh() {
      const current = ++version;
      void pendingChanges(scope)
        .then((rows) => {
          if (version === current) setWork(rows);
        })
        .catch(() => {});
    }
    refresh();
    window.addEventListener('immich-changes', refresh);
    return () => {
      version++;
      window.removeEventListener('immich-changes', refresh);
    };
  }, [scope]);
  return work.filter((change) => change.scope === scope);
}

const syncActions = new Set<(scope: string) => Promise<void>>();
const refreshActions = new Set<(scope: string) => void>();
let denied: string | undefined;
let connected: string | undefined;

export function useImmichSync(timeline?: { scope: string; offline: boolean; connectionError?: string | null }) {
  const { scope, offline, connectionError } = timeline ?? {};
  useLayoutEffect(() => {
    if (scope) discarded.delete(scope);
    const error = connectionError === 'forbidden' || connectionError === 'unauthorized' ? connectionError : undefined;
    if (denied !== error) {
      denied = error;
      if (scope) for (const refresh of refreshActions) refresh(scope);
    }
    if (!scope || offline || denied) return;
    connected = scope;
    const resume = () => {
      for (const sync of syncActions) void sync(scope).catch(() => {});
    };
    resume();
    window.addEventListener('immich-resume', resume);
    return () => {
      connected = undefined;
      window.removeEventListener('immich-resume', resume);
    };
  }, [scope, offline, connectionError]);
}

export interface MutationState<T> {
  value: T;
  pending?: boolean;
  changed?: boolean;
}

interface Options<T> {
  action: string;
  request: (
    scope: string,
    assetId: string,
    value?: T,
    target?: string,
    previous?: T,
    checksum?: string | null,
  ) => Promise<T>;
  valid: (value: unknown) => value is T;
  replayed?: (change: Pending<T>, error?: unknown) => void;
}

export function createImmichMutation<T extends number | boolean>({ action, request, valid, replayed }: Options<T>) {
  const operations = new Map<string, Promise<unknown>>();
  const reads = new Map<string, Promise<MutationState<T>>>();
  const listeners = new Set<() => void>();
  const revisions = new Map<string, number>();

  // A read on reopen and a reconnect must not overtake an outstanding write.
  function run<R>(
    scope: string,
    assetId: string,
    target: string,
    task: (current: Change<T> | undefined) => Promise<R>,
  ) {
    const key = [scope, action, assetId, target];
    const id = JSON.stringify(key);
    const previous = operations.get(id);
    const result = (async () => {
      await previous?.catch(() => {});
      const current = await lookup<Change<T> | undefined>((changes) => changes.get(key));
      return task(current);
    })().finally(() => {
      if (operations.get(id) === result) operations.delete(id);
    });
    operations.set(id, result);
    return result;
  }

  function disconnected(scope: string, reason: unknown) {
    if (connected !== scope) return true;
    if (reason !== 'offline' && reason !== 'unauthorized') return false;
    window.dispatchEvent(new CustomEvent('immich-offline', { detail: scope }));
    return true;
  }

  async function send(change: Pending<T>, background = false): Promise<MutationState<T>> {
    const { scope, assetId, value, target } = change;
    // After an attempt, a lost response may hide a successful write. Undo must
    // then sync its target too, even if it matches the last confirmed state.
    const key = { scope, assetId, action, target };
    const property = action === 'rating' || action === 'favorite';
    if (!change.attempted) await save({ ...change, attempted: true });
    if (connected !== scope) return { value, pending: true };
    try {
      if (background) {
        const remote = await request(scope, assetId, undefined, target, undefined, change.photo?.checksum);
        if (!valid(remote)) throw 'changed';
        if (connected !== scope) return { value, pending: true };
        if (remote === value) {
          await save({ ...key, value, status: 'confirmed', synced: Date.now() });
          return { value, changed: true };
        }
        if (property && change.previous !== undefined && remote !== change.previous) {
          await save({ ...change, conflict: remote });
          return { value, pending: true };
        }
      }
      const result = await request(scope, assetId, value, target, change.previous, change.photo?.checksum);
      if (result !== value) throw 'changed';
    } catch (reason) {
      if (disconnected(scope, reason)) return { value, pending: true, changed: true };
      if (reason === 'conflict' && property) {
        const remote = await request(scope, assetId, undefined, target, undefined, change.photo?.checksum);
        if (valid(remote)) {
          await save({ ...change, conflict: remote });
          return { value, pending: true, changed: true };
        }
      }
      const failure: ReplayFailure | undefined =
        background && (action === 'rating' || action === 'album')
          ? {
              ...key,
              action: 'notice',
              property: action,
              target: crypto.randomUUID(),
              status: 'rejected',
              name: change.photo?.originalFileName ?? assetId,
              reason: String(reason),
            }
          : undefined;
      await save({ ...key, status: 'rejected', error: String(reason), unseen: background && !failure }, failure);
      throw reason;
    }
    await save({ ...key, value, status: 'confirmed', synced: background ? Date.now() : undefined });
    return { value, changed: true };
  }

  function read(scope: string, assetId: string, offline: boolean, fallback?: T | null, target = '') {
    const key = JSON.stringify([scope, assetId, target, offline]);
    const reading = reads.get(key);
    if (reading) return reading;
    const result = run<MutationState<T>>(scope, assetId, target, async (current) => {
      if (denied) throw denied;
      if (current?.status === 'pending') return { value: current.value, pending: true, changed: true };
      if (current?.status === 'rejected' && (offline || current.unseen)) {
        if (!offline) await save({ ...current, unseen: false });
        throw current.error;
      }
      if (current?.status === 'confirmed' && current.synced && Date.now() - current.synced < 5000) {
        await save({ ...current, synced: undefined });
        return { value: current.value, changed: true };
      }
      const key = { scope, assetId, action, target };
      if (offline) {
        if (current?.status === 'confirmed') return { value: current.value };
        if (!valid(fallback)) throw 'offline';
        await save({ ...key, value: fallback, status: 'confirmed' });
        return { value: fallback };
      }
      let value: T;
      try {
        value = await request(scope, assetId, undefined, target);
        if (!valid(value)) throw 'changed';
      } catch (reason) {
        if (!disconnected(scope, reason)) await save({ ...key, status: 'rejected', error: String(reason) });
        throw reason;
      }
      await save({ ...key, value, status: 'confirmed' });
      return { value };
    }).finally(() => reads.delete(key));
    reads.set(key, result);
    return result;
  }

  function write(
    scope: string,
    assetId: string,
    value: T,
    offline: boolean,
    { target = '', knownValue, photo }: { target?: string; knownValue?: T; photo?: Photo } = {},
  ) {
    return run<MutationState<T>>(scope, assetId, target, async (current) => {
      if (denied) throw denied;
      if (!valid(value)) throw 'changed';
      const confirmed = knownValue ?? (current?.status === 'confirmed' ? current.value : undefined);
      if (current?.status === 'pending' && current.conflict !== undefined) throw 'conflict';
      const previous =
        current?.status === 'pending' ? (current.attempted ? current.value : current.previous) : confirmed;
      const change: Pending<T> = { scope, assetId, action, target, value, status: 'pending', photo, previous };
      if (current?.status === 'pending' && !current.attempted && previous === value) {
        await save({ scope, assetId, action, target, value, status: 'confirmed' });
        return { value, changed: true };
      }
      if (offline || scope !== connected) {
        await save({ ...change, previous });
        if (scope === connected) void sync(scope).catch(() => {});
        return { value, pending: true, changed: true };
      }
      await save(change);
      return send(change);
    });
  }

  async function pending(scope: string, assetId: string) {
    const prefix = [scope, action, assetId];
    const records = await lookup<Change<T>[]>((changes) => changes.getAll(IDBKeyRange.bound(prefix, [...prefix, []])));
    const pending = new Map<string, T>();
    for (const record of records) {
      if (record.status === 'pending') pending.set(record.target, record.value);
    }
    return pending;
  }

  function queuedPhotos(scope: string) {
    return lookup<Pending<T>[]>((changes) => changes.index('status').getAll([scope, action, 'pending']));
  }

  async function sync(scope: string) {
    const queued = await queuedPhotos(scope);
    if (!queued.length) return;
    for (const { assetId, target } of queued) {
      if (scope !== connected) return;
      const result = await run(scope, assetId, target, async (change) => {
        if (scope !== connected || change?.status !== 'pending' || change.conflict !== undefined) return;
        // A denied or deleted asset must not block other changes.
        try {
          const result = await send(change, true);
          if (!result.pending) replayed?.(change);
          return result;
        } catch (reason) {
          replayed?.(change, reason);
        }
      });
      if (result?.pending && connected !== scope) break;
    }
    refresh(scope);
  }

  function refresh(scope: string) {
    revisions.set(scope, (revisions.get(scope) ?? 0) + 1);
    listeners.forEach((notify) => notify());
  }

  function subscribe(notify: () => void) {
    listeners.add(notify);
    return () => listeners.delete(notify);
  }

  function useRevision(scope: string) {
    return useSyncExternalStore(subscribe, () => revisions.get(scope) ?? 0);
  }

  syncActions.add(sync);
  refreshActions.add(refresh);
  function resolve(change: Pending<number | boolean>, local: boolean) {
    const { scope, assetId, target } = change;
    return run(scope, assetId, target, async (current) => {
      if (
        scope !== connected ||
        current?.status !== 'pending' ||
        current.conflict === undefined ||
        change.conflict !== current.conflict ||
        current.value !== change.value
      )
        throw 'changed';
      const remote = await request(scope, assetId, undefined, target, undefined, current.photo?.checksum);
      if (!valid(remote) || scope !== connected) throw 'changed';
      if (remote !== current.conflict && remote !== current.value) {
        await save({ ...current, conflict: remote });
        throw 'changed';
      }
      if (local && remote !== current.value) {
        const updated = await request(scope, assetId, current.value, target, remote, current.photo?.checksum);
        if (updated !== current.value) throw 'changed';
      }
      await save({ scope, assetId, target, action, status: 'confirmed', value: local ? current.value : remote });
      refresh(scope);
    });
  }
  return { read, write, pending, sync, resolve, useRevision, queuedPhotos };
}
