import { useOriginalDownload } from './originalDownload';
import { v4 as uuid } from 'uuid';
import { ActionMenu } from './ImmichActionUI';
import { connectionError } from './ImmichLibrary';
import type { OpenProgress } from './ImmichViewer';
import type { Photo } from './ImmichThumbnail';
import type { ImmichAlbum } from '@rapidraw/utils/immichApi';
import { formatBytes } from '@rapidraw/utils/formatBytes';
import { Channel, invoke } from '@tauri-apps/api/core';
import { CloudCheck, CloudDownload, X } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Member {
  photo: Photo;
  sourceId?: string;
}

export interface AlbumStatus {
  album: ImmichAlbum;
  pending: Member[];
  missing: [string, string][];
  cover: Photo | null;
}

interface AlbumProps {
  album: ImmichAlbum;
  saved?: AlbumStatus;
  selection?: never;
}

interface SelectionProps {
  album?: never;
  saved?: never;
  selection: { photos: Photo[]; unpin: boolean; close: () => void };
}

type Props = {
  scope: string;
  offline: boolean;
  refresh?: () => void;
} & (AlbumProps | SelectionProps);

export function useSelectionPins(
  scope: string,
  photos: Photo[] | undefined,
  more: boolean,
  offline: boolean,
  summary: string,
) {
  const { t } = useTranslation();
  const [unpin, setUnpin] = useState<boolean | 'failed'>();
  const [open, setOpen] = useState<boolean>();
  useEffect(() => {
    setUnpin(undefined);
    if (!more || !photos?.length) return;
    let active = true;
    async function check(photos: Photo[]) {
      for (const photo of photos) {
        const status = await invoke<string[] | null>('mobile_immich_pin_status', { scope, photo });
        if (!active) return;
        if (status === null) return setUnpin(false);
      }
      setUnpin(true);
    }
    void check(photos).catch(() => {
      if (active) setUnpin('failed');
    });
    return () => {
      active = false;
    };
  }, [scope, photos, more]);
  const close = () => setOpen(undefined);
  const label = (remove: boolean) => t(remove ? 'mobile.offline.unpin' : 'mobile.offline.pin');
  return {
    action: photos?.length
      ? {
          label: unpin === 'failed' ? t('mobile.libraryFailed') : label(unpin === true),
          icon: unpin === true ? CloudCheck : CloudDownload,
          disabled: typeof unpin !== 'boolean' || (offline && !unpin),
          busy: unpin === undefined,
          run: () => {
            if (typeof unpin === 'boolean') setOpen(unpin);
          },
        }
      : undefined,
    dialog: open !== undefined && photos && (
      <ActionMenu remote={false} title={label(open)} name={summary} close={close}>
        <OfflineAlbum
          key={JSON.stringify(photos.map(({ id }) => id))}
          scope={scope}
          offline={offline}
          selection={{ photos, unpin: open, close }}
        />
      </ActionMenu>
    ),
  };
}

type Plan = { members: Member[]; bytes: number; unknown: boolean };
type Choice = { choices: Photo[]; select: (id: string) => void };

export function OfflineAlbum({ scope, album, saved, offline, refresh, selection }: Props) {
  const { t } = useTranslation();
  const original = useOriginalDownload();
  const [progress, setProgress] = useState<string>();
  const [plan, setPlan] = useState<Plan>();
  const [choice, setChoice] = useState<Choice>();
  const [errors, setErrors] = useState<string[]>([]);
  const task = useRef<AbortController | null>(null);
  const total = saved?.album.assetCount ?? album?.assetCount ?? selection!.photos.length;
  const done = total - (saved?.pending.length ?? total);
  const albumId = album?.id;
  useLayoutEffect(() => () => task.current?.abort(), []);

  function message(reason: unknown) {
    switch (reason) {
      case 'storage':
        return t('mobile.album.storage');
      case 'offline':
        return t('mobile.disconnected');
      case 'conflict':
        return t('mobile.sync.conflict');
      case 'invalid':
      case 'changed':
        return t('mobile.openFailed');
      default:
        return t(connectionError(reason));
    }
  }

  async function run(work: (signal: AbortSignal) => Promise<void>, reload = false) {
    if (task.current) return;
    task.current = new AbortController();
    const { signal } = task.current;
    setErrors([]);
    setProgress(t('immich.settings.working'));
    try {
      await work(signal);
    } catch (reason) {
      if (!signal.aborted) setErrors((prev) => [...prev, message(reason)]);
    } finally {
      task.current = null;
      setChoice(undefined);
      setProgress(undefined);
      if (reload) {
        refresh?.();
        window.dispatchEvent(new Event('immich-pins-changed'));
      }
    }
  }

  async function prepare(signal: AbortSignal) {
    const members: Member[] = saved?.pending ?? selection?.photos.map((photo) => ({ photo })) ?? [];
    if (album && !saved) {
      const photos = new Map<string, Photo>();
      for (let page = 1; ; page++) {
        const result = await invoke<{ items: Photo[]; more: boolean }>('mobile_immich_page', { scope, albumId, page });
        signal.throwIfAborted();
        for (const photo of result.items) photos.set(photo.id, photo);
        if (!result.more) break;
      }
      for (const photo of photos.values()) members.push({ photo });
    }
    if (!members.length) {
      setErrors([t('library.grid.emptyAlbum')]);
      return;
    }
    const sources = new Map<string, Member>();
    let bytes = 0;
    let unknown = false;
    for (const [index, { photo, sourceId }] of members.entries()) {
      setProgress(`${index + 1} / ${members.length} · ${photo.originalFileName}`);
      const resolve = (id?: string) =>
        invoke<{ choices: Photo[] } | { sourceId: string; size: number | null }>('mobile_immich_prepare_pin', {
          scope,
          assetId: photo.id,
          sourceId: id,
        });
      try {
        let result = await resolve(sourceId);
        signal.throwIfAborted();
        if ('choices' in result) {
          const { choices } = result;
          const id = await new Promise<string>((select, reject) => {
            setChoice({ choices, select });
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
          setChoice(undefined);
          result = await resolve(id);
          signal.throwIfAborted();
          if ('choices' in result) throw new Error();
        }
        if (!sources.has(result.sourceId)) {
          sources.set(result.sourceId, { photo, sourceId: result.sourceId });
          if (result.size === null) unknown = true;
          else bytes += result.size;
        }
      } catch (reason) {
        if (selection || signal.aborted || reason === 'offline' || reason === 'unauthorized' || reason === 'storage')
          throw reason;
        setErrors((prev) => [...prev, photo.originalFileName + ' · ' + message(reason)]);
        sources.set(photo.id, { photo, sourceId });
        unknown = true;
      }
    }
    setPlan({ members: [...sources.values()], bytes, unknown });
  }

  async function download(signal: AbortSignal) {
    if (!plan) return;
    setPlan(undefined);
    const { members } = plan;
    if (album && !saved) await invoke('mobile_immich_set_album', { scope, album, members });
    let finished = done;
    for (const { photo, sourceId } of members) {
      signal.throwIfAborted();
      const requestId = uuid();
      const cancel = () => void invoke('mobile_immich_cancel', { requestId });
      signal.addEventListener('abort', cancel);
      const caption = `${finished} / ${done + members.length} · ${photo.originalFileName}`;
      setProgress(caption);
      const progress = new Channel<OpenProgress>();
      progress.onmessage = (value) => {
        if (value.phase !== 'download') return;
        if (!signal.aborted && task.current?.signal === signal)
          setProgress(value.percent === null ? caption : caption + ' · ' + value.percent + '%');
      };
      try {
        const result = await original.open<{ choices?: Photo[]; assetId: string }>(
          photo.originalFileName,
          {
            scope,
            selection: { albumId, assetId: photo.id, sourceId, pin: photo },
            requestId,
            progress,
          },
          signal,
        );
        if (result.choices) throw new Error();
        finished++;
      } catch (reason) {
        if (signal.aborted || reason === 'canceled') break;
        setErrors((prev) => [...prev, photo.originalFileName + ' · ' + message(reason)]);
        if (reason === 'offline' || reason === 'storage' || reason === 'unauthorized') break;
      } finally {
        progress.onmessage = () => {};
        signal.removeEventListener('abort', cancel);
      }
    }
    if (selection && !signal.aborted && finished === members.length) selection.close();
  }

  async function unpinSelection(signal: AbortSignal) {
    if (!selection) return;
    for (const photo of selection.photos) {
      signal.throwIfAborted();
      await invoke('mobile_immich_unpin', { scope, assetId: photo.id });
    }
    await invoke('mobile_immich_cache', { scope });
    selection.close();
  }

  const prepareSelection = useEffectEvent(() => void run(prepare));
  useEffect(() => {
    if (selection?.unpin !== false) return;
    let active = true;
    queueMicrotask(() => {
      if (active) prepareSelection();
    });
    return () => {
      active = false;
    };
  }, [selection?.unpin]);

  const button = 'min-h-touch px-3 text-accent';
  return (
    <div className="max-h-[33dvh] shrink-0 overflow-y-auto px-3 text-sm break-words">
      {original.dialog}
      {progress ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <span role="status">{progress}</span>
            <button
              className={button}
              aria-label={t('library.jobs.cancelDownload')}
              onClick={() => task.current?.abort()}
            >
              <X size={20} />
            </button>
          </div>
          {choice &&
            choice.choices.map((option) => (
              <button key={option.id} className={button} onClick={() => choice.select(option.id)}>
                {option.originalFileName}
              </button>
            ))}
        </>
      ) : plan ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {t('modals.transform.original')} · {formatBytes(plan.bytes, t)}
            {plan.unknown ? ' + ?' : ''}
          </span>
          <button className={button} onClick={() => void run(download, true)}>
            {t('mobile.offline.pin')}
          </button>
          <button
            className={button}
            aria-label={t('modals.confirm.cancel')}
            onClick={() => (selection ? selection.close() : setPlan(undefined))}
          >
            <X size={20} />
          </button>
        </div>
      ) : selection ? (
        <button
          className={button}
          disabled={!selection.unpin && offline}
          onClick={() => void run(selection.unpin ? unpinSelection : prepare, selection.unpin)}
        >
          {t(selection.unpin ? 'mobile.offline.unpin' : 'ui.errors.retry')}
        </button>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-1">
            {saved && (
              <span className="flex items-center gap-2">
                {!saved.pending.length && !saved.missing.length && <CloudCheck size={18} />}
                {done} / {total}
              </span>
            )}
            {!offline && (!saved || saved.pending.length > 0) && (
              <button className={button + ' flex items-center gap-2'} onClick={() => void run(prepare)}>
                <CloudDownload size={18} />
                {t(saved ? 'mobile.album.resume' : 'mobile.offline.pin')}
              </button>
            )}
            {saved && (
              <button
                className={button}
                onClick={() =>
                  void run(async () => {
                    await invoke('mobile_immich_set_album', { scope, album });
                    await invoke('mobile_immich_cache', { scope });
                  }, true)
                }
              >
                {t('mobile.album.unpin')}
              </button>
            )}
          </div>
          {saved?.missing.map(([file, reference]) => (
            <p key={file + reference} className="text-accent">
              {file} · {t('video.mediaPool.missing')} · <bdi>{reference}</bdi>
            </p>
          ))}
          {saved?.missing.length ? (
            <button className={button} onClick={refresh}>
              {t('ui.errors.retry')}
            </button>
          ) : null}
          {saved?.pending.length ? (
            <details className="pb-2 text-accent">
              <summary className="py-2">
                {t('mobile.album.incomplete')} · {saved.pending.length}
              </summary>
              {saved.pending.map(({ photo }) => (
                <p key={photo.id}>{photo.originalFileName}</p>
              ))}
            </details>
          ) : null}
        </>
      )}
      {errors.map((error, i) => (
        <p key={i} role="alert" className="pb-2 text-accent">
          {error}
        </p>
      ))}
    </div>
  );
}
