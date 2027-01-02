import { v4 as uuid } from 'uuid';
import type { UploadCard, UploadSource } from './uploadSource';

type Result = 'uploaded' | 'existing';
type Network = 'wifi' | 'mobile' | 'offline';
export type AlbumTarget = { id?: string; name: string; assets?: string[] };
export type FileOrigin = Pick<UploadSource, 'card' | 'volume'> & Partial<Pick<UploadSource, 'tree' | 'name'>>;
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
  files?: Record<string, { name: string; size?: number; checksum?: string; origin?: FileOrigin }>;
};

export type UploadItem = {
  path: string;
  copy?: string;
  verifying?: boolean;
  verifyFirst?: boolean;
  status: 'queued' | 'copying' | 'uploading' | 'failed' | Result;
  percent?: number;
  error?: string;
  assetId?: string;
};
export type Assignment = AlbumTarget & {
  intent?: string;
  paths?: string[];
  remaining?: string[];
  assigned?: string[];
  waived?: boolean;
  error?: string;
  creating?: boolean;
};
export type UploadJob = TransferOptions & {
  album?: Assignment;
  further?: Assignment[];
  excluded?: { path: string; name: string }[];
  cleanup?: 'requested' | 'failed' | 'done' | 'discard';
  cancelled?: boolean;
  // A continuation can read its predecessor's copies but never owns their removal.
  storageJob?: string;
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
  external?: boolean;
  jobs?: UploadJob[];
  album?: {
    create: (name: string) => Promise<string>;
    add: (id: string, assetId: string, signal: AbortSignal) => Promise<void>;
    refresh?: () => void;
  };
  stage?: (path: string, job: UploadJob, checksum?: string) => Promise<string>;
  remove?: (id: string) => Promise<void>;
  discardCopies?: (job: UploadJob) => Promise<void>;
  removeCopies?: (job: UploadJob) => Promise<void>;
  saveMany?: (jobs: UploadJob[]) => Promise<void>;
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
    if (job.cancelled) continue;
    for (const item of job.items) {
      // Only a live original transfer holds a reservation. Current catalog
      // evidence determines eligibility after a receipt, independent of any
      // outstanding assignment or other original in this job.
      if (confirmed(item)) continue;
      reserved.set(job.files?.[item.path]?.checksum ?? item.copy ?? item.path, { job, item });
    }
  }
  return reserved;
}

export function overlap(jobs: UploadJob[], files: { path: string; checksum?: string }[]) {
  const reserved = reservations(jobs);
  const owners = new Map<string, UploadJob>();
  const unique = new Set<string>();
  let queued = 0;
  for (const file of files) {
    const key = file.checksum ?? file.path;
    if (unique.has(key)) continue;
    unique.add(key);
    const owner = reserved.get(key);
    if (!owner) continue;
    owners.set(owner.job.id, owner.job);
    queued++;
  }
  return { owners: [...owners.values()], queued, added: unique.size - queued };
}

export function reservedUploads(jobs: UploadJob[]) {
  const reserved = reservations(jobs);
  return (path: string, checksum?: string) => reserved.get(checksum ?? path)?.item;
}

export function assignments(job: UploadJob): Assignment[] {
  return [...(job.album ? [job.album] : []), ...(job.further ?? [])];
}

// A receipt or a lost create response may have been recorded only by the
// job that ran first. Transfer that knowledge before removing its history.
function inheritDestinations(recipient: UploadJob, creator: UploadJob) {
  const sources = assignments(creator);
  const inherit = (album: Assignment) => {
    if (album.id || !album.intent) return album;
    const source = sources.find((other) => other.intent === album.intent && (other.id || other.creating));
    return source ? { ...album, id: source.id, creating: !source.id } : album;
  };
  const album = recipient.album && inherit(recipient.album);
  const further = recipient.further?.map(inherit);
  if (album === recipient.album && !further?.some((entry, i) => entry !== recipient.further![i])) return recipient;
  return { ...recipient, album, further };
}

function pendingAssets(job: UploadJob, album: Assignment) {
  const members = new Set(album.assigned);
  const items = job.items.filter((row) => (!album.paths || album.paths.includes(row.path)) && row.assetId);
  return [...new Set([...(album.assets ?? []), ...items.map((row) => row.assetId!)])].filter((id) => !members.has(id));
}

export function remainingAssignments(job: UploadJob, album: Assignment) {
  if (album.waived) return 0;
  const waiting = job.items.filter((row) => (!album.paths || album.paths.includes(row.path)) && !row.assetId);
  return pendingAssets(job, album).length + waiting.length;
}

function readyAlbum(job: UploadJob) {
  return assignments(job).find(
    (album) =>
      !album.error &&
      !album.waived &&
      pendingAssets(job, album).length > 0 &&
      job.items.every(
        (row) => (album.paths && !album.paths.includes(row.path)) || confirmed(row) || row.status === 'failed',
      ),
  );
}

export function jobDone(job: UploadJob) {
  return (
    !!job.cancelled ||
    (job.items.every(confirmed) && assignments(job).every((album) => remainingAssignments(job, album) === 0))
  );
}

export function copied(item: UploadItem) {
  return !!item.copy && !item.verifying;
}

export function ownsCopies(job: UploadJob) {
  // An interruption can leave a receipt on disk before the job is updated.
  return !!job.stage && !job.storageJob && job.cleanup !== 'done';
}

export function canForget(job: UploadJob) {
  return jobDone(job) && !ownsCopies(job);
}

function readyForCleanup(job: UploadJob) {
  return (
    ownsCopies(job) &&
    !job.cancelled &&
    !job.paused &&
    job.items.some(copied) &&
    job.items.every((item) => confirmed(item) && !!item.assetId && !item.verifying)
  );
}

export function canRemoveCopies(job: UploadJob) {
  return (job.cleanup === 'failed' || (!job.cleanup && !job.autoRemove)) && readyForCleanup(job);
}

export function needsCopy(job: UploadJob) {
  return (
    !job.cancelled &&
    !!job.stage &&
    job.items.some((row) => row.verifying || (!row.copy && (row.status === 'queued' || row.status === 'copying')))
  );
}

export function needsCard(job: UploadJob, volume?: string) {
  if (job.cancelled) return false;
  return job.items.some((item) => {
    const source = job.files?.[item.path]?.origin ?? job;
    // Older MediaStore jobs have no volume. Treat that uncertainty like
    // Android does and withhold all releases until this original is safe.
    const card = source.card ?? item.path.startsWith('device:');
    return (
      card &&
      (!volume || !source.volume || source.volume.toUpperCase() === volume.toUpperCase()) &&
      !confirmed(item) &&
      !copied(item)
    );
  });
}

export function createUploadQueue(upload: Upload, options: Options = {}) {
  function requeue(row: UploadItem): UploadItem {
    const next = { ...row, status: 'queued' as const };
    delete next.error;
    delete next.percent;
    return next;
  }

  let jobs = (options.jobs ?? []).map((job) => {
    if (options.external || job.cancelled) return job;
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
  const cancelling = new Set<string>();
  const listeners = new Set<() => void>();

  function notify() {
    jobs = [...jobs];
    listeners.forEach((listener) => listener());
  }

  let committing: Promise<void> | undefined;
  function persist(job: UploadJob) {
    // IDB transactions on this store commit in creation order. Wait for them before the next request.
    if (!options.save) return;
    const saving = committing
      ? committing.then(() => {
          const current = jobs.find((row) => row.id === job.id);
          if (current) return options.save!(current);
        })
      : options.save(job);
    writing = saving.catch(() => {
      storageError = true;
      active?.controller.abort();
      notify();
    });
    return writing;
  }

  function allowed(job: UploadJob) {
    return !job.cancelled && !job.paused && (network === 'wifi' || (network === 'mobile' && job.mobile));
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
    if (cancelling.has(job.id) || index < 0 || (jobs[index].cancelled && !patch.cleanup)) return;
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

  function patchAlbum(job: UploadJob, before: Assignment, after: Assignment) {
    const current = jobs.find((entry) => entry.id === job.id);
    if (!current) return;
    if (before === current.album) update(current, { album: after });
    else if (current.further?.includes(before))
      update(current, { further: current.further.map((a) => (a === before ? after : a)) });
  }

  async function assignAlbum(job: UploadJob, album: Assignment) {
    const controller = new AbortController();
    const { signal } = controller;
    active = { id: job.id, controller };

    const save = async (patch: Partial<typeof album>) => {
      const before = album;
      album = { ...album, ...patch };
      patchAlbum(job, before, album);
      await writing;
    };
    try {
      if (!options.album) throw 'changed';
      const assets = pendingAssets(job, album);
      if (!album.id && album.intent) {
        const shared = jobs
          .flatMap(assignments)
          .find((other) => other.intent === album.intent && (other.id || other.creating));
        if (shared) await save({ id: shared.id, creating: shared.creating });
      }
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
          await save({ remaining: [...remaining], assigned: [...(album.assigned ?? []), assetId] });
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
    if (running || options.external) return writing;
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
        if (options.discardCopies) {
          const discard = jobs.find(
            (job) =>
              job.cancelled &&
              job.cleanup === 'discard' &&
              ownsCopies(job) &&
              !jobs.some((other) => other.storageJob === job.id && !other.cancelled && !other.items.every(confirmed)),
          );
          if (discard) {
            try {
              await options.discardCopies(discard);
              update(discard, { cleanup: 'done' });
            } catch {
              update(discard, { cleanup: 'failed' });
            }
            continue;
          }
        }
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
        // Finish the local pass, including interrupted receipts. Failed reads
        // stay open but never prevent verified siblings from being sent.
        const job = jobs.find((job) => {
          if (cancelling.has(job.id)) return false;
          if (
            needsCard(job, job.volume) &&
            job.volume &&
            (!cards || access(job)) &&
            !job.stage &&
            !readyAlbum(job) &&
            !job.items.some((row) => row.verifyFirst && row.status === 'queued')
          )
            return false;
          return needsCopy(job)
            ? !job.paused && job.items.some(needsStaging)
            : allowed(job) && (job.items.some(({ status }) => status === 'queued') || readyAlbum(job));
        });
        if (!job) break;
        if (needsCopy(job)) {
          await stage(job, job.items.find(needsStaging)!);
          continue;
        }
        const destination = readyAlbum(job);
        if (destination) {
          await assignAlbum(job, destination);
          continue;
        }
        const verify = job.items.find((row) => row.status === 'queued' && row.verifyFirst);
        const { path, copy } = verify ?? job.items.find(({ status }) => status === 'queued')!;
        if (!verify && job.card && job.files?.[path]?.checksum && options.save) {
          // A kill after sending is indistinguishable from a lost reply. Persist
          // enough evidence to ask the server without a second source read.
          update(job, { items: job.items.map((row) => (row.path === path ? { ...row, verifyFirst: true } : row)) });
          continue;
        }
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
          if (
            verify &&
            (item.status === 'uploading' ||
              item.status === 'queued' ||
              ['offline', 'unconfirmed'].includes(item.error ?? ''))
          )
            item.verifyFirst = true;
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
    const changes: UploadJob[] = [];
    const destination = settings.album && { ...settings.album, intent: id };
    if (destination) {
      // Attach only the intersecting subset to each existing job. An album
      // request shares its creation intent, never a pause or network choice.
      for (const owner of jobs.filter((job) => result.ids.includes(job.id))) {
        const existing = assignments(owner).filter((a) => destination.id && a.id === destination.id);
        const paths = owner.items
          .filter(({ path }) => {
            const key = owner.files?.[path]?.checksum ?? path;
            return originals.get(key)?.id === owner.id && !existing.some((a) => !a.paths || a.paths.includes(path));
          })
          .map((row) => row.path);
        const assets = !additions.length && !changes.length ? destination.assets : undefined;
        if (paths.length || assets?.length)
          changes.push({
            ...owner,
            further: [...(owner.further ?? []), { ...destination, assets, paths }],
          });
      }
    }
    const job: UploadJob = {
      ...settings,
      album: destination,
      files: settings.files && Object.fromEntries(additions.map(({ path }) => [path, settings.files![path]])),
      autoRemove: settings.stage && (settings.autoRemove ?? true),
      id,
      created: Date.now(),
      paused: false,
      mobile: settings.mobile ?? mobile,
      items: additions,
    };
    if (additions.length) changes.push(job);
    if (!changes.length) return { result, done: undefined };
    function commit() {
      if (closed) throw Error('closed');
      for (const change of changes) {
        if (change.id === id) jobs = [...jobs, change];
        else {
          const index = jobs.findIndex((current) => current.id === change.id);
          const current = jobs[index];
          jobs = jobs.with(index, { ...current, further: [...(current.further ?? []), change.further!.at(-1)!] });
        }
      }
      notify();
      return { result, done: drain() };
    }
    const transaction = options.saveMany?.(changes) ?? (options.save && Promise.all(changes.map(options.save)));
    if (!transaction) return commit();
    const admission = transaction.then(commit, () => {
      throw Error('storage');
    });
    // Preserve a progress update that raced the transaction without letting
    // a later save overwrite the newly attached destinations.
    committing = admission
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        committing = undefined;
      });
    return admission;
  }

  function submit(paths: string[], settings: TransferOptions) {
    if (!options.save && !options.saveMany) return Promise.resolve(admit(paths, settings));
    const request = accepting.then(() => admit(paths, settings));
    accepting = request.then(
      () => {},
      () => {},
    );
    return request;
  }

  async function cancel(id: string, discard = false) {
    await accepting;
    const job = jobs.find((entry) => entry.id === id);
    if (!job || closed || storageError || jobDone(job)) return false;
    const cancelled: UploadJob = {
      ...job,
      cancelled: true,
      paused: false,
      further: undefined,
      cleanup: discard && ownsCopies(job) ? 'discard' : job.cleanup,
      items: job.items.map((item) => (item.status === 'uploading' || item.status === 'copying' ? requeue(item) : item)),
    };
    const changes = [cancelled];
    const pending = job.further?.filter((album) => remainingAssignments(job, album));
    if (pending?.length) {
      // Only the overlapping subset moves to the independent continuation.
      // Keep immutable original identities and native staged-file receipts.
      const items = cancelled.items.filter((item) =>
        pending.some((album) => !album.paths || album.paths.includes(item.path)),
      );
      changes.push({
        ...job,
        id: uuid(),
        created: Date.now(),
        paused: false,
        storageJob: job.stage ? (job.storageJob ?? job.id) : undefined,
        autoRemove: false,
        cleanup: undefined,
        excluded: undefined,
        items,
        album: pending[0],
        further: pending.slice(1),
        files: job.files && Object.fromEntries(items.map(({ path }) => [path, job.files![path]])),
      });
    }
    // A partially overlapping request may also own assignments in older jobs.
    for (const owner of jobs) {
      if (owner !== job && owner.further?.some((album) => album.intent === id))
        changes.push({ ...owner, further: owner.further.filter((album) => album.intent !== id) });
    }
    cancelling.add(id);
    try {
      if (active?.id === id) active.controller.abort();
      if (options.saveMany) await options.saveMany(changes);
      else if (options.save) await Promise.all(changes.map(options.save));
    } catch (reason) {
      if (!options.external) updateAfterFailure();
      throw reason;
    } finally {
      cancelling.delete(id);
    }
    function updateAfterFailure() {
      cancelling.delete(id);
      update(cancelled, { paused: true, items: cancelled.items });
    }
    if (closed) return false;
    for (const change of changes) {
      const index = jobs.findIndex((entry) => entry.id === change.id);
      jobs = index < 0 ? [...jobs, change] : jobs.with(index, change);
    }
    notify();
    await drain();
    return true;
  }

  return {
    jobs: () => jobs,
    cancel,
    discard(id: string) {
      const job = jobs.find((entry) => entry.id === id);
      if (!job?.cancelled || !ownsCopies(job) || storageError) return;
      return configure(id, { cleanup: 'discard' });
    },
    async forget(id: string) {
      const job = jobs.find((entry) => entry.id === id);
      if (!job || !canForget(job) || closed || storageError) return false;
      await writing;
      const updated = jobs
        .filter((entry) => entry.id !== id)
        .flatMap((entry) => {
          const next = inheritDestinations(entry, job);
          return next === entry ? [] : [next];
        });
      // Android commits the propagation and removal in a single snapshot.
      // For local history commit the receipts first, so even an interruption
      // between the two transactions leaves the evidence intact.
      if (!options.external && updated.length) {
        if (options.saveMany) await options.saveMany(updated);
        else if (options.save) await Promise.all(updated.map(options.save));
      }
      await options.remove?.(id);
      jobs = jobs.filter((entry) => entry.id !== id).map((entry) => inheritDestinations(entry, job));
      notify();
      return true;
    },
    restore(snapshot: UploadJob[]) {
      if (!options.external || closed) return;
      jobs = snapshot;
      storageError = false;
      notify();
    },
    access,
    cardSafe(volume?: string) {
      return !storageError && !jobs.some((job) => needsCard(job, volume));
    },
    get cards() {
      return cards;
    },
    mount(next: UploadCard[]) {
      cards = next;
      mounts++;
      if (options.external) return notify();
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
    retryAlbum(id: string, target: AlbumTarget, index = 0) {
      const job = jobs.find((job) => job.id === id);
      const album = job && assignments(job)[index];
      if (!job || !album?.error || (album.creating && !target.id)) return;
      patchAlbum(job, album, {
        ...album,
        name: target.name,
        id: target.id,
        intent: uuid(),
        creating: false,
        error: undefined,
      });
      return drain();
    },
    skipAlbum(id: string, index: number) {
      const job = jobs.find((job) => job.id === id);
      const album = job && assignments(job)[index];
      if (!job || !album?.error) return;
      patchAlbum(job, album, { ...album, waived: true, remaining: [], error: undefined });
      return drain();
    },
    retryJob(id: string, reason?: string) {
      const job = jobs.find((job) => job.id === id);
      if (!job) return;
      return configure(id, {
        further: !reason ? job.further?.map((a) => ({ ...a, error: undefined })) : job.further,
        album: job.album && !reason ? { ...job.album, error: undefined } : job.album,
        items: job.items.map((row) =>
          row.status === 'failed' && (!reason || row.error === reason) ? requeue(row) : row,
        ),
      });
    },
    async replaceSource(
      id: string,
      path: string,
      replacement: { path: string; name: string; checksum?: string; size?: number },
      origin: UploadSource,
    ) {
      const job = jobs.find((entry) => entry.id === id);
      const item = job?.items.find((row) => row.path === path && row.status === 'failed');
      const checksum = job?.files?.[path]?.checksum;
      if (
        !job ||
        !item ||
        !checksum ||
        replacement.checksum !== checksum ||
        !replacement.path ||
        job.items.some((row) => row !== item && row.path === replacement.path)
      )
        throw Error('changed');
      const files = { ...job.files };
      delete files[path];
      files[replacement.path] = { ...replacement, origin };
      const remap = (album: Assignment) => ({
        ...album,
        paths: album.paths?.map((key) => (key === path ? replacement.path : key)),
      });
      await configure(id, {
        files,
        items: job.items.map((row) => (row === item ? { path: replacement.path, status: 'queued' } : row)),
        album: job.album && remap(job.album),
        further: job.further?.map(remap),
      });
      if (storageError) throw Error('storage');
    },
    exclude(id: string, path: string) {
      const job = jobs.find((entry) => entry.id === id);
      const item = job?.items.find((row) => row.path === path && row.status === 'failed');
      if (!job || !item || item.copy || !['permission', 'source', 'missing-copy', 'changed'].includes(item.error ?? ''))
        return;
      return configure(id, {
        items: job.items.filter((row) => row !== item),
        excluded: [...(job.excluded ?? []), { path, name: job.files?.[path]?.name ?? path }],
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
