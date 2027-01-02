import { v4 as uuid } from 'uuid';
import { invoke } from '@tauri-apps/api/core';

const previews = new Map<string, Blob>();
const thumbnails = new Map<string, Blob>();
// Do not repeat the very same request when its failure switches the UI to offline.
const failedOnline = new Set<string>();

const maxBytes = 16 * 1024 ** 2;
let thumbnailBytes = 0;

export function clearThumbnailMemory() {
  failedOnline.clear();
  previews.clear();
  thumbnails.clear();
  thumbnailBytes = 0;
}

export function discardAccountImages(scope: string) {
  const prefix = JSON.stringify([scope]).slice(0, -1) + ',';
  for (const [key, job] of pending) {
    if (job.options.scope !== scope || job.options.device) continue;
    pending.delete(key);
    job.resolve(null);
    if (job.requestId) void invoke('mobile_immich_cancel', { requestId: job.requestId });
  }
  for (const key of previews.keys()) if (key.startsWith(prefix)) previews.delete(key);
  for (const key of failedOnline) if (key.startsWith(prefix)) failedOnline.delete(key);
  for (const [key, value] of thumbnails) {
    if (!key.startsWith(prefix)) continue;
    thumbnails.delete(key);
    thumbnailBytes -= value.size;
  }
}

function remember(key: string, image: Blob, preview: boolean) {
  if (preview) {
    previews.set(key, image);
    if (previews.size > 5) previews.delete(previews.keys().next().value!);
    return;
  }
  if (image.size > maxBytes) return;
  thumbnails.set(key, image);
  thumbnailBytes += image.size;
  while (thumbnails.size > 400 || thumbnailBytes > maxBytes) {
    const [oldest, blob] = thumbnails.entries().next().value!;
    thumbnails.delete(oldest);
    thumbnailBytes -= blob.size;
  }
}

interface ThumbnailRequest {
  scope: string;
  assetId: string;
  version: string;
  preview?: boolean;
  refresh?: boolean;
  person?: boolean;
  device?: boolean;
  offline?: boolean;
}

export function thumbnailKey({
  scope,
  assetId,
  version,
  preview = false,
  person = false,
  device = false,
}: ThumbnailRequest) {
  return JSON.stringify([scope, assetId, version, preview, person, device]);
}

export function hasThumbnail(options: ThumbnailRequest) {
  return thumbnails.has(thumbnailKey(options));
}

const priorities = { visible: 0, neighbor: 1, ahead: 2, behind: 3, idle: 4 };
type Priority = keyof typeof priorities;

interface Job {
  options: ThumbnailRequest;
  users: Map<symbol, number>;
  promise: Promise<Blob | null>;
  resolve: (image: Blob | null) => void;
  requestId?: string;
  missing?: boolean;
  retriedNetwork?: boolean;
}

const pending = new Map<string, Job>();
let running = 0;
let scheduled = false;

// Reconcile once after React has released the old viewport and subscribed to the new one.
function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    const queue = [];
    for (const [key, job] of pending) {
      if (!job.users.size) {
        pending.delete(key);
        job.resolve(null);
        if (job.requestId && !job.options.device) void invoke('mobile_immich_cancel', { requestId: job.requestId });
      } else if (!job.requestId) {
        queue.push({ key, job, priority: Math.min(...job.users.values()) });
      }
    }
    queue.sort((a, b) => a.priority - b.priority);
    for (const { key, job } of queue) {
      if (running >= 4) break;
      void download(key, job);
    }
  });
}

async function download(key: string, job: Job) {
  running++;
  const { preview = false, person = false, offline, device, ...options } = job.options;
  const idleOnly = () => Math.min(...job.users.values()) === priorities.idle;
  const idle = idleOnly();
  let retry = false;
  try {
    const requestId = uuid();
    job.requestId = requestId;
    const bytes = device
      ? await invoke<string>('mobile_device_image', { id: options.assetId, preview })
      : await invoke<ArrayBuffer>('mobile_immich_thumbnail', { ...options, preview, person, requestId, idle });
    if (pending.get(key) !== job) return;
    // Idle writes stay on disk. A tile promoted during the write now needs the bytes.
    if (idle) {
      if (idleOnly()) job.resolve(new Blob());
      else retry = true;
      return;
    }
    const image =
      typeof bytes === 'string'
        ? new Blob([Uint8Array.from(atob(bytes), (char) => char.charCodeAt(0))], { type: 'image/jpeg' })
        : new Blob([bytes]);
    remember(key, image, preview);
    job.resolve(image);
  } catch (reason) {
    // A cached timeline can reconnect while its offline disk lookup is in flight.
    if ((offline && !job.options.offline) || (idle && !idleOnly())) retry = true;
    else if (idle && reason === 'offline' && !job.retriedNetwork) {
      // Android can report Wi-Fi before a pooled connection has noticed the handover.
      // Retry once through the queue so cancellation and the native Wi-Fi gate still apply.
      job.retriedNetwork = true;
      await new Promise((resolve) => setTimeout(resolve, 1200));
      retry = true;
    } else {
      if (!device && !idle && offline === false && reason === 'offline' && pending.get(key) === job) {
        failedOnline.add(key);
        if (failedOnline.size > 400) failedOnline.delete(failedOnline.values().next().value!);
        window.dispatchEvent(new CustomEvent('immich-offline', { detail: options.scope }));
      }
      job.missing = reason === 'missing' || reason === 'invalid';
      job.resolve(null);
    }
  } finally {
    if (retry) job.requestId = undefined;
    else if (pending.get(key) === job) pending.delete(key);
    running--;
    schedule();
  }
}

export function acquireThumbnail(options: ThumbnailRequest, priority: Priority = 'visible') {
  const key = thumbnailKey(options);
  const cache = options.preview ? previews : thumbnails;
  if (options.refresh) {
    const old = cache.get(key);
    if (old && !options.preview) thumbnailBytes -= old.size;
    cache.delete(key);
  }
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return { promise: Promise.resolve(hit) };
  }
  if (failedOnline.delete(key) && options.offline) return { promise: Promise.resolve(null) };
  let job = pending.get(key);
  if (!job) {
    let resolve!: Job['resolve'];
    const promise = new Promise<Blob | null>((done) => {
      resolve = done;
    });
    job = { options, users: new Map(), promise, resolve };
    pending.set(key, job);
  } else if (options.offline === false) {
    job.options = options;
  }
  const user = Symbol();
  job.users.set(user, priorities[priority]);
  schedule();
  return {
    promise: job.promise,
    get missing() {
      return job.missing;
    },
    release() {
      if (job.users.delete(user) && pending.get(key) === job) schedule();
    },
  };
}
