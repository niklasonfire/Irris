import { thumbHashToDataURL } from 'thumbhash';

export const hashScreens = 6;
const limit = 512;
const cache = new Map<string, string | undefined>();

function decode(hash: string) {
  try {
    const bytes = Uint8Array.from(atob(hash), (char) => char.charCodeAt(0));
    // The decoder silently treats missing coefficients as zeros. Reject truncated hashes.
    const alpha = !!(bytes[2] & 128);
    const short = bytes[3] & 7;
    const long = alpha ? 5 : 7;
    if (!short || short > long) return;
    let coefficients = 10 + (alpha ? 14 : 0); // chroma and optional alpha
    for (let y = 0; y < long; y++) coefficients += Math.ceil((Math.max(3, short) * (long - y)) / long);
    if (bytes.length !== (alpha ? 6 : 5) + Math.ceil((coefficients - 1) / 2)) return;
    return thumbHashToDataURL(bytes);
  } catch {
    return;
  }
}

export function placeholder(hash: string | null) {
  if (!hash || hash.length > 40) return;
  if (!cache.has(hash)) {
    if (cache.size >= limit) cache.delete(cache.keys().next().value!);
    cache.set(hash, decode(hash));
  }
  return cache.get(hash);
}

const waiting = new Map<string, Set<(src: string) => void>>();
export function cachedPlaceholder(hash: string) {
  return cache.get(hash);
}

export function waitForPlaceholder(hash: string, receive: (src: string) => void) {
  if (cache.has(hash)) {
    const src = cache.get(hash);
    if (src) receive(src);
    return;
  }
  const listeners = waiting.get(hash) ?? new Set();
  listeners.add(receive);
  waiting.set(hash, listeners);
  schedule();
  return () => {
    listeners.delete(receive);
    if (!listeners.size) waiting.delete(hash);
  };
}

let frame = 0;
const ahead = new Set<string>();
function schedule() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const deadline = performance.now() + 3;
    while (waiting.size || ahead.size) {
      const hash = waiting.keys().next().value ?? ahead.keys().next().value!;
      ahead.delete(hash);
      const src = placeholder(hash);
      if (src) waiting.get(hash)?.forEach((receive) => receive(src));
      waiting.delete(hash);
      if (performance.now() >= deadline) {
        schedule();
        break;
      }
    }
  });
}

export function preparePlaceholders(hashes: (string | null | undefined)[]) {
  for (const hash of hashes) {
    if (hash && !cache.has(hash)) ahead.add(hash);
    if (ahead.size === limit) break;
  }
  if (ahead.size) schedule();
  return () => ahead.clear();
}

export function clearPlaceholders() {
  ahead.clear();
  cache.clear();
}
