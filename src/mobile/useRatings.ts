import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import {
  connectionMessage,
  createImmichMutation,
  forEachPhoto,
  usePhotoValues,
  type MutationState,
} from './immichMutations';
import type { Photo } from './ImmichThumbnail';

// The queue reserves undefined for a read. Zero means explicitly unrated.
export type Rating = -1 | 0 | 1 | 2 | 3 | 4 | 5;
export function isRating(n: unknown): n is Rating {
  return typeof n === 'number' && Number.isInteger(n) && n >= -1 && n <= 5;
}
const ratings = createImmichMutation<Rating>({
  action: 'rating',
  valid: isRating,
  request: (scope, assetId, rating, _target, previous, checksum) =>
    invoke('mobile_immich_rating', { scope, assetId, rating, previous, checksum }),
});

export const resolveRating = ratings.resolve;

interface Change {
  photo: Photo;
  before: Rating;
  after: Rating;
}

interface Saved extends Change {
  queuedAtRevision?: number;
}

interface Status extends Partial<MutationState<Rating>> {
  error?: ReturnType<typeof ratingError>;
}

function ratingError(reason: unknown) {
  return (
    connectionMessage(reason) ??
    (reason === 'not-owned' ? ('mobile.rating.notOwned' as const) : ('mobile.rating.failed' as const))
  );
}

export function useRatings(scope: string, photos: Photo[], offline: boolean) {
  const [retryable, setRetryable] = useState<Change[]>([]);
  const [undoable, setUndoable] = useState<Saved[]>([]);
  const revision = ratings.useRevision(scope);
  const { values, setValues, writing, setWriting, reading, busy } = usePhotoValues<Status>(
    scope,
    photos,
    offline,
    revision,
    async ({ id, rating }) => {
      try {
        return await ratings.read(scope, id, offline, isRating(rating) ? rating : undefined);
      } catch (reason) {
        return offline && reason === 'offline' ? {} : { error: ratingError(reason) };
      }
    },
  );
  useEffect(() => {
    if (!undoable.length || retryable.length) return;
    const timer = window.setTimeout(() => setUndoable([]), 5000);
    return () => window.clearTimeout(timer);
  }, [undoable, retryable]);

  // Show the failed writes first so Retry always names its actual target.
  const selected = new Set(photos.map(({ id }) => id));
  const retries = retryable.filter(({ photo }) => selected.has(photo.id));
  const failed = retries.length ? retries.map(({ photo }) => photo) : photos.filter(({ id }) => values.get(id)?.error);
  const eligible = photos.flatMap((photo) => {
    const status = values.get(photo.id);
    return status?.value !== undefined && !status.error ? [{ photo, before: status.value }] : [];
  });
  const mixed = eligible.some(({ before }) => before !== eligible[0].before);
  const mixedRejection = mixed && eligible.some(({ before }) => before === -1);
  const value = mixed ? undefined : eligible[0]?.before;
  const disabled = !eligible.length || busy;

  async function apply(changes: Change[], mode: 'rate' | 'undo' | 'retry') {
    if (writing || !changes.length) return false;
    setWriting(true);
    const changed = new Map(values);
    const saved = mode === 'retry' ? [...undoable] : [];
    const retry: Change[] = [];
    let success = true;
    await forEachPhoto(changes, async (change) => {
      const {
        photo: { id },
        before,
        after,
      } = change;
      try {
        const result = await ratings.write(scope, id, after, offline, { knownValue: before, photo: change.photo });
        changed.set(id, result);
        if (mode !== 'undo') saved.push({ ...change, queuedAtRevision: result.pending ? revision : undefined });
      } catch (reason) {
        success = false;
        changed.set(id, { error: ratingError(reason) });
        // After revocation, Retry must check access before offering another write.
        if (reason !== 'forbidden' && reason !== 'unauthorized' && reason !== 'not-owned') retry.push(change);
      }
    });
    setValues(changed);
    setUndoable(saved);
    setRetryable(retry);
    setWriting(false);
    return success;
  }

  async function revalidate() {
    if (offline) return true;
    const updated = new Map(values);
    let unchanged = true;
    await forEachPhoto(eligible, async ({ photo, before }) => {
      try {
        const value = await invoke<Rating>('mobile_immich_rating', {
          scope,
          assetId: photo.id,
          checksum: photo.checksum,
        });
        if (!isRating(value)) throw 'changed';
        if (value !== before) {
          unchanged = false;
          updated.set(photo.id, { value });
        }
      } catch (reason) {
        unchanged = false;
        updated.set(photo.id, { error: ratingError(reason) });
      }
    });
    if (!unchanged) setValues(updated);
    return unchanged;
  }

  function retry() {
    if (retries.length) return void apply(retries, 'retry');
    const next = new Map(values);
    for (const { id } of failed) next.delete(id);
    setValues(next);
  }

  return {
    revalidate,
    value,
    reading,
    mixed,
    mixedRejection,
    eligible: eligible.map(({ photo }) => photo),
    disabled,
    failed,
    pending:
      !writing &&
      (undoable.length
        ? undoable.some(({ queuedAtRevision }) => queuedAtRevision === revision)
        : photos.some(({ id }) => values.get(id)?.pending)),
    error: !writing && failed.length ? values.get(failed[0].id)?.error : undefined,
    retry,
    last: !writing ? undoable[0] : undefined,
    undo: () =>
      void apply(
        undoable.map(({ photo, before, after }) => ({ photo, before: after, after: before })),
        'undo',
      ),
    rate: (after: Rating) =>
      apply(
        eligible.flatMap(({ photo, before }) => (before === after ? [] : [{ photo, before, after }])),
        'rate',
      ),
  };
}

export type Ratings = ReturnType<typeof useRatings>;
