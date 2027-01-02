import { v4 as uuid } from 'uuid';
import type { UploadCard } from './uploadSource';

type Result = 'uploaded' | 'existing';
type Network = 'wifi' | 'mobile' | 'offline';
export type AlbumTarget = { id?: string; name: string; assets?: string[] };
export type TransferOptions = {
  album?: AlbumTarget;
  source?: string;
  tree?: string;
  volume?: string;
  cover?: string;
  card?: boolean;
  stage?: boolean;
  autoRemove?: boolean;
  mobile?: boolean;
  files?: Record<string, { name: string; size?: number; checksum?: string }>;
};

export type UploadItem = {
  path: string;
  copy?: string;
  verifying?: boolean;
  status: 'queued' | 'copying' | 'uploading' | 'failed' | Result;
  percent?: number;
  error?: string;
  assetId?: string;
};
export type UploadJob = TransferOptions & {
  album?: AlbumTarget & { remaining?: string[]; error?: string; creating?: boolean };
  cleanup?: 'requested' | 'failed' | 'done';
  id: string;
  created: number;
  mobile: boolean;
  paused: boolean;
  items: UploadItem[];
};

type Upload = (
  path: string,
  progress: (percent: number) => void,
  job: UploadJob,
  signal: AbortSignal,
) => Promise<Result | { status: Result; assetId: string }>;

interface Options {
  jobs?: UploadJob[];
  album?: {
    create: (name: string) => Promise<string>;
    add: (id: string, assetId: string, signal: AbortSignal) => Promise<void>;
    refresh?: () => void;
  };
  stage?: (path: string, job: UploadJob, checksum?: string) => Promise<string>;
  removeCopies?: (job: UploadJob) => Promise<void>;
  save?: (job: UploadJob) => Promise<void>;
  network?: Network;
  mobile?: boolean;
}

export function confirmed(item: UploadItem) {
  return item.status === 'uploaded' || item.status === 'existing';
}

export interface Acceptance {
  ids: string[];
  added: number;
  queued: number;
  originals: { checksum: string; id: string; path: string; decision?: string }[];
}

function reservations(jobs: UploadJob[]) {
  const reserved = new Map<string, { job: UploadJob; item: UploadItem }>();
  for (const job of jobs) {
    if (jobDone(job)) continue;
    for (const item of job.items) {
      reserved.set(job.files?.[item.path]?.checksum ?? item.copy ?? item.path, { job, item });
    }
  }
  return reserved;
}

export function reservedUploads(jobs: UploadJob[]) {
  const reserved = reservations(jobs);
  return (path: string, checksum?: string) => reserved.get(checksum ?? path)?.item;
}

export function jobDone(job: UploadJob) {
  return job.items.every(confirmed) && (!job.album || job.album.remaining?.length === 0);
}

export function copied(item: UploadItem) {
  return !!item.copy && !item.verifying;
}

function readyForCleanup(job: UploadJob) {
  return (
    !!job.stage &&
    !job.paused &&
    job.cleanup !== 'done' &&
    job.items.some(copied) &&
    job.items.every((item) => confirmed(item) && !!item.assetId && !item.verifying)
  );
}

export function canRemoveCopies(job: UploadJob) {
  return (job.cleanup === 'failed' || (!job.cleanup && !job.autoRemove)) && readyForCleanup(job);
}

export function needsCopy(job: UploadJob) {
  return job.stage && !job.items.every((item) => confirmed(item) || copied(item));
}

export function needsCard(job: UploadJob) {
  return job.card && job.items.some((item) => !confirmed(item) && !item.copy && !item.verifying);
}

export function createUploadQueue(upload: Upload, options: Options = {}) {
  function requeue(row: UploadItem): UploadItem {
    const next = { ...row, status: 'queued' as const };
    delete next.error;
    delete next.percent;
    return next;
  }

  let jobs = (options.jobs ?? []).map((job) => {
    // Reopen local copies without consulting the card. Completed jobs may already be cleaned up.
    const recheck = job.stage && !job.items.every(confirmed);
    // Copies are serial. The next row can already have an atomic receipt on disk
    // if Android killed the process before the IndexedDB transaction committed.
    const interrupted =
      recheck && job.items.find((row) => !row.copy && (row.status === 'queued' || row.status === 'copying'));
    return {
      ...job,
      items: job.items.map((row) => {
        const item = row.status === 'uploading' || row.status === 'copying' ? requeue(row) : row;
        // A confirmed row no longer needs a source read. Native cleanup verifies
        // all receipts again before removing any copies, including older jobs.
        if (confirmed(item)) return item.verifying ? { ...item, verifying: undefined } : item;
        return recheck && (item.copy || row === interrupted) ? { ...item, verifying: true } : item;
      }),
    };
  });
  let network = options.network ?? 'wifi';
  let cards: UploadCard[] | undefined;
  let mounts = 0;
  let mobile = options.mobile ?? false;
  let running = false;
  let closed = false;
  let active: { id: string; controller: AbortController } | undefined;
  let writing: Promise<void> | undefined;
  let storageError = false;
  const listeners = new Set<() => void>();

  function notify() {
    jobs = [...jobs];
    listeners.forEach((listener) => listener());
  }

  function persist(job: UploadJob) {
    // IDB transactions on this store commit in creation order. Wait for them before the next request.
    if (!options.save) return;
    writing = options.save(job).catch(() => {
      storageError = true;
      active?.controller.abort();
      notify();
    });
    return writing;
  }

  function allowed(job: UploadJob) {
    return !job.paused && (network === 'wifi' || (network === 'mobile' && job.mobile));
  }

  function access({ volume, tree }: { volume?: string; tree?: string }) {
    if (!volume || !cards) return;
    const mounted = cards.find((card) => card.volume === volume);
    if (!mounted) return 'missing';
    if (!mounted.sources.some((source) => source.tree === tree)) return 'permission';
  }

  function failure(job: UploadJob, path: string, reason: unknown, mounted: number): UploadItem {
    // The card can return before the old provider read reports its failure.
    if (reason === 'source' && job.volume && mounted !== mounts && !access(job)) return { path, status: 'queued' };
    return { path, status: 'failed', error: String(reason) };
  }

  function update(job: UploadJob, patch: Partial<UploadJob>, save = true) {
    if (closed) return;
    const index = jobs.findIndex(({ id }) => id === job.id);
    const next = { ...jobs[index], ...patch };
    jobs = jobs.with(index, next);
    if (active?.id === job.id && !allowed(next)) active.controller.abort();
    if (save) persist(next);
    notify();
  }

  function needsStaging(row: UploadItem) {
    return row.verifying || (!row.copy && row.status === 'queued');
  }

  async function stage(job: UploadJob, item: UploadItem) {
    const replace = (next: UploadItem, save = true) => {
      const current = jobs.find((entry) => entry.id === job.id);
      if (!current) return;
      const index = current.items.findIndex((entry) => entry.path === item.path);
      update(current, { items: current.items.with(index, next) }, save);
    };
    const { path } = item;
    const mounted = mounts;
    if (!item.verifying) replace({ path, status: 'copying' }, false);
    try {
      const expected = item.copy ?? job.files?.[path]?.checksum;
      const copy = await options.stage?.(path, job, expected);
      if (!copy || (expected && copy !== expected)) throw 'missing-copy';
      const current = jobs.find((entry) => entry.id === job.id)?.items.find((row) => row.path === path);
      if (current) replace({ ...(item.verifying ? current : item), copy, verifying: undefined });
    } catch (reason) {
      replace(failure(job, path, reason, mounted));
    }
  }

  async function assignAlbum(job: UploadJob) {
    const controller = new AbortController();
    const { signal } = controller;
    active = { id: job.id, controller };
    let album = job.album!;
    const save = async (patch: Partial<typeof album>) => {
      album = { ...album, ...patch };
      update(job, { album });
      await writing;
    };
    try {
      if (!options.album || job.items.some((row) => !row.assetId)) throw 'changed';
      const assets = album.remaining ?? [
        ...new Set([...(album.assets ?? []), ...job.items.map((row) => row.assetId!)]),
      ];
      if (!album.id) {
        // A missing response cannot prove that a create failed. Persist intent first
        // and let the user pick the server album if its ID was never received.
        if (album.creating) throw 'unconfirmed';
        await save({ creating: true });
        if (signal.aborted) return save({ creating: false });
        const id = await options.album.create(album.name);
        if (!id) throw 'unconfirmed';
        await save({ id, creating: false });
      }
      const remaining = new Set(assets);
      let error: string | undefined;
      for (const assetId of assets) {
        if (signal.aborted) break;
        try {
          await options.album.add(album.id!, assetId, signal);
          remaining.delete(assetId);
          await save({ remaining: [...remaining] });
        } catch (reason) {
          if (signal.aborted) break;
          error = String(reason);
          if (error === 'offline' || error === 'unauthorized') break;
        }
      }
      if (error) await save({ error });
    } catch (reason) {
      await save({ error: String(reason) });
    } finally {
      active = undefined;
      options.album?.refresh?.();
    }
  }

  async function drain() {
    if (running) return writing;
    running = true;
    try {
      while (!closed && !storageError) {
        if (writing) {
          const pending = writing;
          await pending;
          if (writing === pending) writing = undefined;
          continue;
        }
        // Wait for the last confirmation (or manual removal request) to commit.
        // Album membership can be retried independently, using only the verified asset IDs.
        if (options.removeCopies) {
          const pending = jobs.find(
            (job) => (job.cleanup === 'requested' || (!job.cleanup && job.autoRemove)) && readyForCleanup(job),
          );
          if (pending) {
            try {
              await options.removeCopies(pending);
              update(pending, { cleanup: 'done' });
            } catch {
              update(pending, { cleanup: 'failed' });
            }
            continue;
          }
        }
        // A staged job never starts sending until every local file has been verified.
        const job = jobs.find((job) => {
          if (needsCard(job) && job.volume && (!cards || access(job))) return false;
          return needsCopy(job)
            ? !job.paused && job.items.some(needsStaging)
            : allowed(job) &&
                (job.items.some(({ status }) => status === 'queued') ||
                  (job.album && !job.album.error && job.items.every(confirmed) && !jobDone(job)));
        });
        if (!job) break;
        if (needsCopy(job)) {
          await stage(job, job.items.find(needsStaging)!);
          continue;
        }
        if (job.album && job.items.every(confirmed)) {
          await assignAlbum(job);
          continue;
        }
        const { path, copy } = job.items.find(({ status }) => status === 'queued')!;
        const mounted = mounts;
        const controller = new AbortController();
        active = { id: job.id, controller };
        const replace = (item: UploadItem) => {
          const current = jobs.find(({ id }) => id === job.id);
          if (!current || active?.controller !== controller) return;
          const index = current.items.findIndex((row) => row.path === path);
          if (
            item.status === 'uploading' &&
            current.items[index].percent === item.percent &&
            current.items[index].status === item.status
          )
            return;
          if (copy && item.error !== 'missing-copy') item.copy = copy;
          update(current, { items: current.items.with(index, item) }, item.status !== 'uploading');
        };
        const progress = (percent: number) => replace({ path, status: 'uploading', percent });
        progress(0);
        try {
          const result = await upload(path, progress, job, controller.signal);
          controller.signal.throwIfAborted();
          replace({ path, ...(typeof result === 'string' ? { status: result } : result) });
        } catch (reason) {
          // A canceled request can report an older network after Wi-Fi has already returned.
          if (!controller.signal.aborted) {
            if (reason === 'wifi') network = job.mobile ? 'offline' : 'mobile';
            if (reason === 'disconnected') network = 'offline';
          }
          if (controller.signal.aborted || reason === 'wifi' || reason === 'disconnected') {
            replace({ path, status: 'queued' });
          } else {
            replace(failure(job, path, reason, mounted));
          }
        } finally {
          active = undefined;
        }
      }
    } finally {
      running = false;
    }
  }

  function configure(id: string, patch: Partial<UploadJob>) {
    const job = jobs.find((job) => job.id === id);
    if (!job) return;
    update(job, patch);
    return drain();
  }

  // Admission is serialized separately from long running I/O. Only committed
  // jobs may be observed, paused, looked up or picked up by the executor.
  let accepting = Promise.resolve();
  function admit(paths: string[], settings: TransferOptions) {
    if (closed || storageError) throw Error('storage');
    const reserved = reservations(jobs);
    const id = uuid();
    const additions: UploadItem[] = [];
    const originals = new Map<string, Acceptance['originals'][number]>();
    for (const path of paths) {
      const checksum = settings.files?.[path]?.checksum ?? path;
      if (originals.has(checksum)) continue;
      const owner = reserved.get(checksum);
      if (!owner) additions.push({ path, status: 'queued' });
      originals.set(checksum, { checksum, path, id: owner?.job.id ?? id, decision: owner?.item.error });
    }
    const result: Acceptance = {
      ids: [...new Set(Array.from(originals.values(), (row) => row.id))],
      originals: [...originals.values()],
      added: additions.length,
      queued: originals.size - additions.length,
    };
    if (!additions.length) return { result, done: undefined };
    const job: UploadJob = {
      ...settings,
      files: settings.files && Object.fromEntries(additions.map(({ path }) => [path, settings.files![path]])),
      autoRemove: settings.stage && (settings.autoRemove ?? true),
      id,
      created: Date.now(),
      paused: false,
      mobile: settings.mobile ?? mobile,
      items: additions,
    };
    function commit() {
      if (closed) throw Error('closed');
      jobs = [...jobs, job];
      notify();
      return { result, done: drain() };
    }
    return options.save
      ? options.save(job).then(commit, () => {
          throw Error('storage');
        })
      : commit();
  }

  function submit(paths: string[], settings: TransferOptions) {
    if (!options.save) return Promise.resolve(admit(paths, settings));
    const request = accepting.then(() => admit(paths, settings));
    accepting = request.then(
      () => {},
      () => {},
    );
    return request;
  }

  return {
    jobs: () => jobs,
    access,
    get cards() {
      return cards;
    },
    mount(next: UploadCard[]) {
      cards = next;
      mounts++;
      // Android can miss the unmount while stopped. A fresh match for the
      // original tree may retry provider errors, never unrelated failures.
      for (const job of jobs) {
        if (!job.volume || access(job) || !needsCard(job) || !job.items.some((item) => item.error === 'source'))
          continue;
        update(job, { items: job.items.map((row) => (row.error === 'source' ? requeue(row) : row)) });
      }
      notify();
      return drain();
    },
    items: () => jobs.flatMap((job) => job.items),
    get network() {
      return network;
    },
    get mobile() {
      return mobile;
    },
    get storageError() {
      return storageError;
    },
    setDefault(value: boolean) {
      mobile = value;
      notify();
    },
    retrySave() {
      storageError = false;
      jobs.forEach(persist);
      notify();
      return drain();
    },
    clear() {
      closed = true;
      active?.controller.abort();
      jobs = [];
      notify();
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    connection(next: Network) {
      network = next;
      if (jobs.some((job) => job.id === active?.id && !allowed(job))) active?.controller.abort();
      notify();
      return drain();
    },
    pause: (id: string, paused: boolean) => configure(id, { paused }),
    allowMobile: (id: string, mobile: boolean) => configure(id, { mobile }),
    removeCopies(id: string) {
      const job = jobs.find((job) => job.id === id);
      if (!job || storageError || !canRemoveCopies(job)) return;
      return configure(id, { cleanup: 'requested' });
    },
    retryAlbum(id: string, target: AlbumTarget) {
      const job = jobs.find((job) => job.id === id);
      if (!job?.album?.creating || !job.album.error) return;
      return configure(id, { album: { ...target, assets: job.album.assets } });
    },
    retryJob(id: string, reason?: string) {
      const job = jobs.find((job) => job.id === id);
      if (!job) return;
      return configure(id, {
        album: job.album && !reason ? { ...job.album, error: undefined } : job.album,
        items: job.items.map((row) =>
          row.status === 'failed' && (!reason || row.error === reason) ? requeue(row) : row,
        ),
      });
    },
    retry(id: string, path: string) {
      const job = jobs.find((entry) => entry.id === id);
      const item = job?.items.find((row) => row.path === path && row.status === 'failed');
      if (!job || !item) return;
      return configure(id, {
        items: [...job.items.filter((row) => row !== item), requeue(item)],
      });
    },
    async accept(paths: string[], settings: TransferOptions = {}) {
      if (!paths.length || paths.some((path) => !/^[0-9a-f]{40}$/.test(settings.files?.[path]?.checksum ?? '')))
        throw Error('source');
      return (await submit(paths, settings)).result;
    },
    async add(paths: string[], settings: TransferOptions = {}) {
      const { result, done } = await submit(paths, settings);
      await done;
      return result;
    },
  };
}
