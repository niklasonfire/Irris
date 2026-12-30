import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';

export interface Favorite {
  value: boolean;
  pending?: boolean;
  changed?: boolean;
}

// Reopening an asset while its PATCH is outstanding must not overtake that write.
const writes = new Map<string, Promise<boolean>>();

export function useFavoriteRevision(scope: string) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!scope) return;
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener('immich-resume', refresh);
    return () => window.removeEventListener('immich-resume', refresh);
  }, [scope]);
  return revision;
}

export async function readFavorite(
  scope: string,
  assetId: string,
  offline: boolean,
  _known?: boolean | null,
): Promise<Favorite> {
  if (offline) throw 'offline';
  await writes.get(JSON.stringify([scope, assetId]))?.catch(() => undefined);
  const value = await invoke<boolean>('mobile_immich_favorite', { scope, assetId });
  if (typeof value !== 'boolean') throw new Error();
  return { value };
}

export async function writeFavorite(
  scope: string,
  assetId: string,
  favorite: boolean,
  offline: boolean,
): Promise<Favorite> {
  if (offline) throw 'offline';
  const key = JSON.stringify([scope, assetId]);
  if (writes.has(key)) throw new Error();
  const write = invoke<boolean>('mobile_immich_favorite', { scope, assetId, favorite });
  writes.set(key, write);
  try {
    const value = await write;
    if (value !== favorite) throw new Error();
    return { value, changed: true };
  } finally {
    writes.delete(key);
  }
}
