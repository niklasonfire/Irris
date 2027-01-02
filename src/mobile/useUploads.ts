import { v4 as uuid } from 'uuid';
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useEffectEvent, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { createUploadQueue, type UploadJob } from './uploadQueue';
import type { UploadCard } from './uploadSource';
import { transferAlbums } from './albumMembership';
import type { Timeline } from './ImmichLibrary';
import type { Photo } from './ImmichThumbnail';
import type { Saved } from './ImmichViewer';

const store = 'jobs';
async function history(scope: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('irris-transfers', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(store, { keyPath: ['scope', 'id'] }).createIndex('scope', 'scope');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const jobs = await new Promise<UploadJob[]>((resolve, reject) => {
    const read = db.transaction(store).objectStore(store).index('scope').getAll(scope);
    read.onsuccess = () => resolve(read.result.sort((a, b) => a.created - b.created));
    read.onerror = () => reject(read.error);
  });
  const saveMany = (jobs: UploadJob[]) =>
    new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite', { durability: 'strict' });
      for (const job of jobs) tx.objectStore(store).put({ ...job, scope });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  return { jobs, saveMany, save: (job: UploadJob) => saveMany([job]), close: () => db.close() };
}

interface NativeJobs {
  revision: number;
  jobs?: string;
  conflict?: boolean;
  notice?: string;
  expired?: boolean;
}

function request(scope: string, operation: object) {
  return invoke<NativeJobs>('mobile_transfer_jobs', { scope, operation });
}

async function nativeHistory(scope: string) {
  const snapshot = await request(scope, {});
  let revision = snapshot.revision;
  let closed = false;
  let pending = Promise.resolve();
  let restore: (jobs: UploadJob[]) => void;
  let polling = false;
  async function poll(force = false) {
    if (closed || (polling && !force)) return;
    polling = true;
    try {
      const result = await request(scope, { since: force ? -1 : revision, notice: true });
      if (closed || result.revision < revision) return;
      if (result.jobs) {
        revision = result.revision;
        restore(JSON.parse(result.jobs));
        window.dispatchEvent(new CustomEvent('immich-indexed', { detail: { complete: false } }));
      }
      if (result.notice)
        window.dispatchEvent(new CustomEvent('irris-transfer', { detail: { id: result.notice, scope } }));
      if (result.expired) window.dispatchEvent(new CustomEvent('immich-offline', { detail: scope }));
    } finally {
      polling = false;
    }
  }
  function saveMany(changes: UploadJob[]) {
    const expected = revision;
    const write = pending.then(async () => {
      if (closed) throw Error('closed');
      const result = await request(scope, { changes, revision: expected });
      if (result.conflict) {
        await poll(true);
        throw Error('storage');
      }
      revision = Math.max(revision, result.revision);
    });
    pending = write.catch(() => {});
    return write;
  }
  const control = async (id: string, patch: { paused?: boolean; mobile?: boolean }) => {
    if (closed) return;
    await request(scope, { id, ...patch });
    await poll(true);
  };
  let timer: number | undefined;
  const refresh = () => {
    if (!document.hidden && !closed) void pending.then(() => poll()).catch(() => {});
  };
  const resume = () => {
    if (!closed) void request(scope,{resume:true}).catch(()=>{});
  };
  return {
    jobs: JSON.parse(snapshot.jobs!) as UploadJob[],
    external: true,
    saveMany,
    save: (job: UploadJob) => saveMany([job]),
    start(update: typeof restore) {
      restore = update;
      timer = window.setInterval(refresh, 1250);
      document.addEventListener('visibilitychange', refresh);
      window.addEventListener('irris-transfer-notice', refresh);
      window.addEventListener('irris-network',resume);
    },
    pause: (id: string, paused: boolean) => control(id, { paused }),
    allowMobile: (id: string, mobile: boolean) => control(id, { mobile }),
    close() {
      closed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('irris-transfer-notice', refresh);
      window.removeEventListener('irris-network',resume);
    },
  };
}

export async function openUploads(scope: string, published: (saved: Saved) => void) {
  const native = isTauri() ? await nativeHistory(scope) : undefined;
  const storage = native ?? (await history(scope));
  const preference = 'irris-mobile-data:' + scope;
  const reconnecting = new Set<string>();
  const queue = createUploadQueue(
    async (path, report, job, signal) => {
      const progress = new Channel<number>();
      progress.onmessage = report;
      const requestId = uuid();
      const cancel = () => void invoke('mobile_immich_cancel', { requestId }).catch(() => {});
      signal.addEventListener('abort', cancel);
      try {
        const { photo, existing } = await invoke<{ photo: Photo; existing: boolean }>('mobile_immich_upload_original', {
          scope,
          path,
          progress,
          requestId,
          mobile: job.mobile,
          checksum: job.files?.[path]?.checksum,
          stagedJob: job.stage ? job.id : undefined,
        });
        signal.throwIfAborted();
        if (!photo.id) throw 'unconfirmed';
        reconnecting.delete(path);
        published({ cover: photo, members: [photo.id] });
        return { status: existing ? 'existing' : 'uploaded', assetId: photo.id };
      } catch (reason) {
        // A server can reconnect successfully but keep failing verification for one asset.
        // Leave that file retryable instead of reconnecting forever and blocking the others.
        if (!signal.aborted && reason === 'offline' && !reconnecting.delete(path)) {
          reconnecting.add(path);
          window.dispatchEvent(new CustomEvent('immich-offline', { detail: scope }));
          throw 'disconnected';
        }
        throw reason;
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
    {
      ...storage,
      album: transferAlbums(scope),
      network: 'offline',
      mobile: localStorage.getItem(preference) === 'true',
      removeCopies: (job) =>
        invoke('mobile_immich_remove_copies', {
          scope,
          jobId: job.id,
          copies: job.items.filter((item) => item.copy).map((item) => [item.path, item.copy, item.assetId]),
        }),
      stage: (path, job, checksum) => {
        const required = job.items.reduce(
          (sum, item) => sum + (item.copy ? 0 : (job.files?.[item.path]?.size ?? 0)),
          0,
        );
        return invoke<string>('mobile_immich_stage_original', {
          scope,
          jobId: job.id,
          path,
          required,
          checksum,
        });
      },
    },
  );
  native?.start(queue.restore);
  let revision = 0;
  return Object.assign(queue, {
    pause: native?.pause ?? queue.pause,
    allowMobile: native?.allowMobile ?? queue.allowMobile,
    scope,
    async refreshCards() {
      const current = ++revision;
      const cards = await invoke<UploadCard[]>('mobile_removable_cards').catch(() => []);
      if (current === revision) void queue.mount(cards ?? []);
    },
    close() {
      revision++;
      queue.clear();
      storage.close();
    },
    defaultMobile(value: boolean) {
      localStorage.setItem(preference, String(value));
      queue.setDefault(value);
    },
  });
}

export type Queue = Awaited<ReturnType<typeof openUploads>>;
const empty = () => undefined;
const noopSubscribe = () => empty;

export function useUploads(timeline: Timeline | undefined, published: (saved: Saved) => void) {
  const scope = timeline?.scope;
  const connected = !!scope && !timeline?.offline && !timeline?.connectionError;
  const [loaded, setLoaded] = useState<Queue>();
  const [failed, setFailed] = useState<string>();
  const [revision, retry] = useState(0);
  const publish = useEffectEvent((owner: string, saved: Saved) => {
    if (owner === scope) published(saved);
  });
  useLayoutEffect(() => {
    if (!scope) return;
    let active = true;
    let close: (() => void) | undefined;
    void openUploads(scope, (saved) => publish(scope, saved))
      .then((queue) => {
        if (!active) return queue.close();
        close = queue.close;
        setLoaded(queue);
        setFailed(undefined);
      })
      .catch(() => {
        if (active) setFailed(scope);
      });
    return () => {
      active = false;
      close?.();
      setLoaded(undefined);
    };
  }, [scope, revision]);

  const uploads = loaded?.scope === scope ? loaded : undefined;
  useEffect(() => {
    if (!uploads) return;
    const refresh = () => {
      if (!document.hidden) void uploads.refreshCards();
    };
    void refresh();
    window.addEventListener('irris-storage', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('irris-storage', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [uploads]);
  useEffect(() => {
    if (!uploads) return;
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      if (!connected || !navigator.onLine) return uploads!.connection('offline');
      const wifi = await invoke<boolean>('mobile_immich_transfer_wifi').catch(() => false);
      if (current === revision) void uploads!.connection(wifi === true ? 'wifi' : 'mobile');
    }
    void refresh();
    window.addEventListener('irris-network', refresh);
    window.addEventListener('immich-resume', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      revision++;
      window.removeEventListener('irris-network', refresh);
      window.removeEventListener('immich-resume', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [uploads, connected]);
  const jobs = useSyncExternalStore(uploads?.subscribe ?? noopSubscribe, uploads?.jobs ?? empty);
  return { uploads, jobs: jobs ?? [], loadFailed: !!scope && scope === failed, reload: () => retry((n) => n + 1) };
}
