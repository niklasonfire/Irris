import { connectionMessage, forEachPhoto, usePhotoValues } from './immichMutations';
import { useEffect } from 'react';
import { readFavorite, writeFavorite, useFavoriteRevision, type Favorite } from './immichFavorites';
import type { Photo } from './ImmichThumbnail';

interface Status extends Partial<Favorite> {
  error?: ReturnType<typeof favoriteError>;
  retry?: boolean;
}

function favoriteError(reason: unknown) {
  return (
    connectionMessage(reason) ??
    (reason === 'not-owned' ? ('mobile.actions.notOwned' as const) : ('mobile.actions.failed' as const))
  );
}

export function useFavorites(scope: string, photos: Photo[], offline: boolean) {
  const revision = useFavoriteRevision(scope);
  const { values, setValues, setWriting, reading, busy } = usePhotoValues<Status>(
    scope,
    photos,
    offline,
    revision,
    async ({ id, favorite }) => {
      try {
        return await readFavorite(scope, id, offline, favorite);
      } catch (reason) {
        return offline && reason === 'offline' ? {} : { error: favoriteError(reason) };
      }
    },
  );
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
    await forEachPhoto(targets, async (photo) => {
      const { id } = photo;
      const current = values.get(id)!;
      const desired = intent === 'retry' ? current.retry : intent === 'undo' ? !current.value : intent;
      if (desired === undefined) {
        next.delete(id);
        return;
      }
      if (current.value === desired) return;
      try {
        next.set(id, {
          ...(await writeFavorite(scope, id, desired, offline, { photo, knownValue: current.value })),
          changed: true,
        });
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
    window.dispatchEvent(new CustomEvent('immich-favorites-changed', { detail: scope }));
  }

  const last = changed.length ? values.get(changed[0].id) : undefined;
  return {
    busy,
    reading,
    eligible,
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
