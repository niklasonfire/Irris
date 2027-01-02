import { invoke } from '@tauri-apps/api/core';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionFeedback } from './ImmichActionUI';
import type { CatalogEvidence } from './gallery';
import type { Saved } from './ImmichViewer';
import type { Timeline } from './ImmichLibrary';
import type { Photo } from './ImmichThumbnail';
import { collectionPages } from './collectionPages';
import { createImmichMutation, forEachPhoto } from './immichMutations';

export type Collection = 'archive' | 'trash';
type View = Collection | 'timeline' | 'results';
export const ArchiveView = createContext<View>('timeline');

interface Replay {
  scope: string;
  photo: Photo;
  archived: boolean;
  error?: unknown;
}

const archive = createImmichMutation<boolean>({
  action: 'archive',
  replayed: ({ scope, photo, value }, error) => {
    if (photo)
      window.dispatchEvent(
        new CustomEvent<Replay>('immich-archive-sync', { detail: { scope, photo, archived: value, error } }),
      );
  },
  valid: (value): value is boolean => typeof value === 'boolean',
  request: (scope, assetId, archived, _target, _previous, checksum) =>
    invoke<boolean>('mobile_immich_archive', { scope, assetId, archived, checksum }),
});

interface Update {
  photo: Photo;
  archived: boolean;
  pending?: boolean;
  trashed?: boolean;
}

type Move = 'archive' | 'unarchive' | 'trash' | 'restore';
interface Feedback {
  message: string;
  failed: Photo[];
  undo?: { photos: Photo[]; move: Move };
}

function useArchiveState(timeline?: Timeline) {
  const { t } = useTranslation();
  const scope = timeline?.scope ?? '';
  const offline = !!timeline?.offline;
  const [updates, setUpdates] = useState(new Map<string, Update>());
  const [source, setSource] = useState(scope);
  const [feedback, setFeedback] = useState<Feedback>();
  const [busy, setBusy] = useState(false);
  const revision = archive.useRevision(scope);
  const active = useRef(scope);
  useLayoutEffect(() => {
    active.current = scope;
    return () => {
      active.current = '';
    };
  }, [scope]);
  if (scope !== source) {
    setSource(scope);
    setBusy(false);
    setUpdates(new Map());
    setFeedback(undefined);
  }
  useLayoutEffect(() => {
    function replay(event: Event) {
      const result = (event as CustomEvent<Replay>).detail;
      if (result.scope !== scope) return;
      const { photo, archived, error } = result;
      setUpdates((current) => new Map(current).set(photo.id, { photo, archived: error ? !archived : archived }));
      if (!error) window.dispatchEvent(new CustomEvent('immich-indexed', { detail: { complete: true } }));
      if (error)
        setFeedback({
          message: t(error === 'forbidden' ? 'mobile.connection.forbidden' : 'mobile.diagnostics.failed'),
          failed: [photo],
        });
    }
    function synced(event: Event) {
      // A completed server delta supersedes earlier moves in this session.
      if (!(event as CustomEvent).detail?.synced) return;
      setUpdates((current) => new Map([...current].filter(([, update]) => update.pending)));
    }
    window.addEventListener('immich-indexed', synced);
    window.addEventListener('immich-archive-sync', replay);
    return () => {
      window.removeEventListener('immich-indexed', synced);
      window.removeEventListener('immich-archive-sync', replay);
    };
  }, [scope, t]);

  useEffect(() => {
    if (!scope) return;
    let active = true;
    void archive
      .queuedPhotos(scope)
      .then((pending) => {
        if (!active) return;
        setUpdates((current) => {
          const next = new Map(current);
          for (const [id, update] of current) if (update.pending) next.delete(id);
          for (const { photo, value } of pending) {
            if (photo) next.set(photo.id, { photo, archived: value, pending: true });
          }
          return next;
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [scope, revision]);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 6000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  function status(photo: Photo) {
    return updates.get(photo.id)?.archived ?? photo.archived;
  }

  function belongs(update: Update, view: View) {
    return update.trashed
      ? view === 'trash'
      : view === 'results' || view === (update.archived ? 'archive' : 'timeline');
  }

  function count(ids: Set<string>, view: Collection) {
    let count = ids.size;
    for (const [id, update] of updates) {
      if (belongs(update, view)) {
        if (!ids.has(id)) count++;
      } else if (ids.has(id)) count--;
    }
    return count;
  }

  function visible(photos: Photo[], view: View) {
    if (!updates.size) return photos;
    const items = new Map(photos.map((p) => [p.id, p]));
    for (const [id, update] of updates) {
      if (!belongs(update, view)) items.delete(id);
      else if (view !== 'results' && !items.has(id)) items.set(id, update.photo);
    }
    return Array.from(items.values());
  }

  // Keep the device original hidden while an offline archive waits for replay.
  // Never synthesize a remote asset that is absent from the local catalog.
  function project(catalog?: CatalogEvidence): CatalogEvidence | undefined {
    if (!catalog || !updates.size) return catalog;
    return {
      ...catalog,
      copies: catalog.copies.map((copy) => {
        const update = updates.get(copy.id);
        if (!update) return copy;
        return {
          ...copy,
          archived: update.archived,
          state: update.trashed ? 'trash' : update.archived ? 'archive' : 'timeline',
        };
      }),
    };
  }

  function visibleStacks(stacks: Map<string, Saved>, view: View) {
    // Inside a collection each version is an independent action target. Never
    // replace a visible stack member with a cover that just left this view.
    if (view === 'trash' || view === 'archive') return new Map<string, Saved>();
    return new Map(
      [...stacks].filter(([id, { cover }]) => {
        // A matching member is an action target in its own right. Its cover
        // need not be part of this album or search result.
        if (view === 'results' && id !== cover.id) return false;
        const current = updates.get(cover.id);
        return !current?.trashed && (view === 'results' || !status(cover));
      }),
    );
  }

  async function apply(photos: Photo[], move: Move, undo = false) {
    const remote = move === 'trash' || move === 'restore';
    const archived = move === 'archive';
    if (busy || (remote && offline)) return;
    setBusy(true);
    setFeedback(undefined);
    const changed: Update[] = [];
    const failed: Photo[] = [];
    let message = '';
    await forEachPhoto(photos, async (photo) => {
      if (active.current !== scope) return;
      try {
        if (remote) {
          if (updates.get(photo.id)?.pending) throw 'pending';
          const value = await invoke<boolean>('mobile_immich_trash', {
            scope,
            assetId: photo.id,
            restore: move === 'restore',
            checksum: photo.checksum,
          });
          if (typeof value !== 'boolean') throw 'unsupported';
          changed.push({ photo, archived: value, trashed: move === 'trash' });
        } else {
          const current = status(photo);
          if (current === archived || current == null) return;
          const result = await archive.write(scope, photo.id, archived, offline, { knownValue: current, photo });
          changed.push({ photo, archived, pending: result.pending });
        }
      } catch (reason) {
        failed.push(photo);
        switch (reason) {
          case 'pending':
            message = t('mobile.organize.pending');
            break;
          case 'unsupported':
            message = t('mobile.organize.unsupported');
            break;
          case 'offline':
            window.dispatchEvent(new CustomEvent('immich-offline', { detail: scope }));
            message = t('mobile.disconnected');
            break;
          case 'forbidden':
          case 'not-owned':
            message = t('mobile.connection.forbidden');
            break;
          case 'unauthorized':
            message = t('mobile.connection.unauthorized');
            break;
          default:
            message = t('mobile.diagnostics.failed');
        }
      }
    });
    if (active.current !== scope) return;
    const successful = changed.map(({ photo }) => photo);
    if (successful.length) {
      const view = move === 'trash' ? 'all' : move === 'restore' ? 'trash' : archived ? 'timeline' : 'archive';
      window.dispatchEvent(new CustomEvent('immich-moved', { detail: { photos: successful, view } }));
      if (remote) window.dispatchEvent(new CustomEvent('immich-albums-changed', { detail: { scope } }));
      if (changed.some((x) => !x.pending))
        window.dispatchEvent(new CustomEvent('immich-indexed', { detail: { complete: true } }));
      setUpdates((current) => {
        const next = new Map(current);
        for (const update of changed) next.set(update.photo.id, update);
        return next;
      });
    }
    const labels = { archive: 'archived', unarchive: 'unarchived', trash: 'trashed', restore: 'restored' } as const;
    const inverse = { archive: 'unarchive', unarchive: 'archive', trash: 'restore' } as const;
    setFeedback({
      message:
        message || (changed.some((x) => x.pending) ? t('mobile.sync.pending') : t(`mobile.organize.${labels[move]}`)),
      failed,
      undo: !undo && successful.length && move !== 'restore' ? { photos: successful, move: inverse[move] } : undefined,
    });
    setBusy(false);
  }
  return { busy, feedback, status, count, visible, visibleStacks, project, apply };
}

const State = createContext<ReturnType<typeof useArchiveState> | null>(null);

export function ImmichArchive({ timeline, children }: { timeline?: Timeline; children: ReactNode }) {
  const value = useArchiveState(timeline);
  return <State.Provider value={value}>{children}</State.Provider>;
}

export function useArchive() {
  return useContext(State)!;
}

// Read the same account-filtered pages as the grid. Keeping only IDs lets us
// apply queued changes and undo without retaining a second gallery in memory.
export function useCollectionCount(timeline: Timeline | undefined, active: boolean, collection: Collection) {
  const { count } = useArchive();
  const [ids, setIds] = useState<Set<string>>();
  const { scope, offline } = timeline ?? {};
  useEffect(() => {
    if (!scope || !active) return;
    let current = true;
    async function read(scope: string) {
      const result = new Set<string>();
      for await (const items of collectionPages(scope, collection, offline)) {
        if (!current) return;
        for (const item of items) result.add(item.id);
      }
      if (current) setIds(result);
    }
    void read(scope).catch((reason) => {
      if (!current) return;
      setIds(undefined);
      if (reason === 'offline' && !offline) window.dispatchEvent(new CustomEvent('immich-offline', { detail: scope }));
    });
    return () => {
      current = false;
    };
  }, [scope, offline, active, collection]);
  return ids && count(ids, collection);
}

export function ArchiveFeedback() {
  const { feedback, apply } = useArchive();
  if (!feedback) return null;
  const { undo, message, failed } = feedback;
  return (
    <ActionFeedback
      message={message}
      failed={failed}
      error={!!failed.length}
      undo={undo ? () => void apply(undo.photos, undo.move, true) : undefined}
    />
  );
}

export function useRemovedPhoto(photo: Photo | undefined, removed: () => void) {
  const current = useContext(ArchiveView);
  useLayoutEffect(() => {
    if (!photo) return;
    function moved(event: Event) {
      const { view, photos } = (event as CustomEvent<{ view: View | 'all'; photos: Photo[] }>).detail;
      if ((view === current || view === 'all') && photos.some((item) => item.id === photo!.id)) removed();
    }
    window.addEventListener('immich-moved', moved);
    return () => window.removeEventListener('immich-moved', moved);
  }, [current, photo, removed]);
}
