import { v4 as uuid } from 'uuid';

type Result = 'uploaded' | 'existing';
type Network = 'wifi' | 'mobile' | 'offline';
export type TransferOptions = {
  source?: string;
  tree?: string;
  cover?: string;
  card?: boolean;
  stage?: boolean;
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
  stage?: (path: string, job: UploadJob) => Promise<string>;
  save?: (job: UploadJob) => Promise<void>;
  network?: Network;
  mobile?: boolean;
}

export function confirmed(item: UploadItem) {
  return item.status === 'uploaded' || item.status === 'existing';
}

// Scoped to a single account's queue. Different grants can refer to the
// same bytes and a provider can reuse a path for a different original.
export function reservedUploads(jobs: UploadJob[]) {
  const reserved = new Map<string, UploadItem>();
  for (const job of jobs) {
    for (const item of job.items) {
      reserved.set(job.files?.[item.path]?.checksum ?? item.copy ?? item.path, item);
    }
  }
  return reserved;
}

export function copied(item: UploadItem) {
  return !!item.copy && !item.verifying;
}

export function needsCopy(job: UploadJob) {
  return job.stage && !job.items.every(copied);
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
    return {
      ...job,
      items: job.items.map((row) => {
        const item = row.status === 'uploading' || row.status === 'copying' ? requeue(row) : row;
        return recheck && item.copy ? { ...item, verifying: true } : item;
      }),
    };
  });
  let network = options.network ?? 'wifi';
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
    if (!item.verifying) replace({ path, status: 'copying' }, false);
    try {
      const copy = await options.stage?.(path, job);
      if (!copy) throw 'missing-copy';
      const current = jobs.find((entry) => entry.id === job.id)?.items.find((row) => row.path === path);
      if (current) replace({ ...(item.verifying ? current : item), copy, verifying: undefined });
    } catch (reason) {
      replace({ path, status: 'failed', error: String(reason) });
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
        // A staged job never starts sending until every local file has been verified.
        const job = jobs.find((job) =>
          needsCopy(job)
            ? !job.paused && job.items.some(needsStaging)
            : allowed(job) && job.items.some(({ status }) => status === 'queued'),
        );
        if (!job) break;
        if (needsCopy(job)) {
          await stage(job, job.items.find(needsStaging)!);
          continue;
        }
        const { path, copy } = job.items.find(({ status }) => status === 'queued')!;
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
            replace({ path, status: 'failed', error: String(reason) });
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

  return {
    jobs: () => jobs,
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
    retryJob(id: string, reason?: string) {
      const job = jobs.find((job) => job.id === id);
      if (!job) return;
      return configure(id, {
        items: job.items.map((row) =>
          row.status === 'failed' && (!reason || row.error === reason) ? requeue(row) : row,
        ),
      });
    },
    retry(path: string) {
      const job = jobs.find((job) => job.items.some((row) => row.path === path && row.status === 'failed'));
      if (!job) return;
      return configure(job.id, {
        items: [...job.items.filter((row) => row.path !== path), requeue(job.items.find((row) => row.path === path)!)],
      });
    },
    add(paths: string[], options: TransferOptions = {}) {
      if (closed) return;
      const reserved = reservedUploads(jobs);
      const additions: UploadItem[] = [];
      for (const path of paths) {
        const key = options.files?.[path]?.checksum ?? path;
        if (reserved.has(key) || reserved.has(path)) continue;
        const item: UploadItem = { path, status: 'queued' };
        additions.push(item);
        reserved.set(key, item);
      }
      if (!additions.length) return;
      const job: UploadJob = {
        ...options,
        id: uuid(),
        created: Date.now(),
        paused: false,
        mobile: options.mobile ?? mobile,
        items: additions,
      };
      jobs = [...jobs, job];
      persist(job);
      notify();
      return drain();
    },
  };
}
