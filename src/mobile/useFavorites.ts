import { useEffect, useState } from 'react';
import { readFavorite, writeFavorite, useFavoriteRevision, type Favorite } from './immichFavorites';
import type { Photo } from './ImmichThumbnail';

interface Status extends Partial<Favorite> {
  error?: ReturnType<typeof favoriteError>;
  retry?: boolean;
}

function favoriteError(reason: unknown) {
  switch (reason) {
    case 'unauthorized':
    case 'forbidden':
      return `mobile.connection.${reason}` as const;
    case 'not-owned':
      return 'mobile.actions.notOwned' as const;
    case 'offline':
      return 'mobile.disconnected' as const;
    default:
      return 'mobile.actions.failed' as const;
  }
}

// A large selection shouldn't start an unbounded number of requests.
async function forEachPhoto(photos: Photo[], work: (photo: Photo) => Promise<void>) {
  const queue = photos.values();
  async function worker() {
    for (const photo of queue) await work(photo);
  }
  await Promise.all(Array.from({ length: Math.min(4, photos.length) }, worker));
}

export function useFavorites(scope: string, photos: Photo[], offline: boolean) {
  const [values, setValues] = useState(new Map<string, Status>());
  const [writing, setWriting] = useState(false);
  const revision = useFavoriteRevision(scope);
  const [source, setSource] = useState({ offline, revision });
  if (!writing && (source.offline !== offline || source.revision !== revision)) {
    setSource({ offline, revision });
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
      if (current) next.set(id, current);
    }
    void forEachPhoto(missing, async ({ id, favorite }) => {
      await Promise.resolve();
      if (!active) return;
      try {
        next.set(id, await readFavorite(scope, id, offline, favorite));
      } catch (reason) {
        next.set(id, offline && reason === 'offline' ? {} : { error: favoriteError(reason) });
      }
    }).then(() => {
      if (active) setValues(next);
    });
    return () => {
      active = false;
    };
  }, [scope, photos, offline, values, writing]);

  const busy = writing || photos.some(({ id }) => !values.has(id));
  const eligible = photos.filter(({ id }) => values.get(id)?.value !== undefined && !values.get(id)?.error);
  const known = (eligible.length ? eligible : photos)
    .map(({ id }) => values.get(id)?.value)
    .filter((value) => value !== undefined);
  const pressed = known.some((value) => value !== known[0]) ? ('mixed' as const) : known[0];
  const changed = photos.filter(({ id }) => values.get(id)?.changed);
  const failed = photos.filter(({ id }) => values.get(id)?.error);
  const unresolved = failed.some(({ id }) => values.get(id)?.retry !== undefined);

  useEffect(() => {
    if (!changed.length || busy || failed.length) return;
    const timer = window.setTimeout(() => {
      setValues(new Map([...values].map(([id, value]) => [id, { ...value, changed: false }])));
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [values, changed.length, failed.length, busy]);

  async function apply(targets: Photo[], intent: 'undo' | 'retry' | boolean) {
    if (busy) return;
    setWriting(true);
    const next = new Map(values);
    if (intent !== 'retry') for (const { id } of changed) next.set(id, { ...values.get(id), changed: false });
    await forEachPhoto(targets, async ({ id }) => {
      const current = values.get(id)!;
      const desired = intent === 'retry' ? current.retry : intent === 'undo' ? !current.value : intent;
      if (desired === undefined) {
        next.delete(id);
        return;
      }
      if (current.value === desired) return;
      try {
        next.set(id, { ...(await writeFavorite(scope, id, desired, offline)), changed: true });
      } catch (reason) {
        const denied = reason === 'forbidden' || reason === 'unauthorized' || reason === 'not-owned';
        // A lost response may follow a successful write. Retry the intended value, never a toggle.
        next.set(id, {
          value: denied ? current.value : undefined,
          error: favoriteError(reason),
          retry: denied ? undefined : desired,
        });
      }
    });
    setValues(next);
    setWriting(false);
  }

  const last = changed.length ? values.get(changed[0].id) : undefined;
  return {
    busy,
    pressed: unresolved ? undefined : pressed,
    disabled: unresolved || !eligible.length,
    failed,
    error: failed.length ? values.get(failed[0].id)?.error : undefined,
    changed: last?.value,
    pending: photos.some(({ id }) => values.get(id)?.pending),
    toggle: () => apply(eligible, pressed !== true),
    undo: () => apply(changed, 'undo'),
    retry: () => apply(failed, 'retry'),
  };
}
