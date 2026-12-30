import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { createImmichMutation, forEachPhoto, type MutationState } from './immichMutations';
import type { Photo } from './ImmichThumbnail';

// The queue reserves undefined for a read. Zero means explicitly unrated.
export type Rating = -1 | 0 | 1 | 2 | 3 | 4 | 5;
function isRating(n: unknown): n is Rating {
  return typeof n === 'number' && Number.isInteger(n) && n >= -1 && n <= 5;
}
const ratings = createImmichMutation<Rating>({
  action: 'rating',
  valid: isRating,
  request: (scope, assetId, rating) => invoke('mobile_immich_rating', { scope, assetId, rating }),
});

interface Change {
  photo: Photo;
  before: Rating;
  after: Rating;
}

interface Status extends Partial<MutationState<Rating>> {
  error?: ReturnType<typeof ratingError>;
}

function ratingError(reason: unknown) {
  switch (reason) {
    case 'unauthorized':
    case 'forbidden':
      return `mobile.connection.${reason}` as const;
    case 'not-owned':
      return 'mobile.rating.notOwned' as const;
    case 'offline':
      return 'mobile.disconnected' as const;
    default:
      return 'mobile.rating.failed' as const;
  }
}

export function useRatings(scope: string, photos: Photo[], offline: boolean) {
  const [values, setValues] = useState(new Map<string, Status>());
  const [writing, setWriting] = useState(false);
  const [retryable, setRetryable] = useState<Change[]>([]);
  const [undoable, setUndoable] = useState<Change[]>([]);
  useEffect(() => {
    if (!undoable.length || retryable.length) return;
    const timer = window.setTimeout(() => setUndoable([]), 5000);
    return () => window.clearTimeout(timer);
  }, [undoable, retryable]);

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
    void forEachPhoto(missing, async ({ id, rating }) => {
      if (!active) return;
      try {
        next.set(id, await ratings.read(scope, id, offline, isRating(rating) ? rating : undefined));
      } catch (reason) {
        next.set(id, offline && reason === 'offline' ? {} : { error: ratingError(reason) });
      }
    }).then(() => {
      if (active) setValues(next);
    });
    return () => {
      active = false;
    };
  }, [scope, photos, offline, values, writing]);

  const failed = photos.filter(({ id }) => values.get(id)?.error);
  const eligible = photos.flatMap((photo) => {
    const status = values.get(photo.id);
    return status?.value !== undefined && !status.error ? [{ photo, before: status.value }] : [];
  });
  const value = eligible[0]?.before;
  const disabled = !eligible.length || writing || photos.some(({ id }) => !values.has(id));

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
        changed.set(id, await ratings.write(scope, id, after, offline, '', before));
        if (mode !== 'undo') saved.push(change);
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

  function retry() {
    if (retryable.length) return void apply(retryable, 'retry');
    const next = new Map(values);
    for (const { id } of failed) next.delete(id);
    setValues(next);
  }

  return {
    value,
    disabled,
    failed,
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
