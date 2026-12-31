import { v4 as uuid } from 'uuid';

type Result = 'uploaded' | 'existing';
type Network = 'wifi' | 'mobile' | 'offline';
export type TransferOptions = {
  source?: string;
  tree?: string;
  cover?: string;
  card?: boolean;
  mobile?: boolean;
  files?: Record<string, { name: string; size?: number }>;
};

export type UploadItem = {
  path: string;
  status: 'queued' | 'uploading' | 'failed' | Result;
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
  save?: (job: UploadJob) => Promise<void>;
  network?: Network;
  mobile?: boolean;
}

export function confirmed(item: UploadItem) {
  return item.status === 'uploaded' || item.status === 'existing';
}

export function createUploadQueue(upload: Upload, options: Options = {}) {
  let jobs = (options.jobs ?? []).map((job) => ({
    ...job,
    // Interrupted requests re-enter the native duplicate check, never assume success.
    items: job.items.map((row) => (row.status === 'uploading' ? { ...row, status: 'queued' as const } : row)),
  }));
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
        const job = jobs.find((job) => allowed(job) && job.items.some(({ status }) => status === 'queued'));
        if (!job) break;
        const { path } = job.items.find(({ status }) => status === 'queued')!;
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
          row.status === 'failed' && (!reason || row.error === reason) ? { path: row.path, status: 'queued' } : row,
        ),
      });
    },
    retry(path: string) {
      const job = jobs.find((job) => job.items.some((row) => row.path === path && row.status === 'failed'));
      if (!job) return;
      return configure(job.id, {
        items: [...job.items.filter((row) => row.path !== path), { path, status: 'queued' }],
      });
    },
    add(paths: string[], options: TransferOptions = {}) {
      if (closed) return;
      const additions = new Set(paths);
      for (const job of jobs) for (const row of job.items) additions.delete(row.path);
      if (!additions.size) return;
      const job: UploadJob = {
        ...options,
        id: uuid(),
        created: Date.now(),
        paused: false,
        mobile: options.mobile ?? mobile,
        items: Array.from(additions, (path) => ({ path, status: 'queued' })),
      };
      jobs = [...jobs, job];
      persist(job);
      notify();
      return drain();
    },
  };
}
