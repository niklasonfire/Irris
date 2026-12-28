import MobileDiagnostics from './MobileDiagnostics';
import { syncError } from './ImmichConflict';
import type { SearchSelection } from './ImmichSearch';
import { formatBytes } from '@rapidraw/utils/formatBytes';
import { ImmichViewer, type Saved } from './ImmichViewer';
import { Thumbnail, type Photo } from './ImmichThumbnail';
import { LoaderCircle, Layers } from 'lucide-react';
import {
  createContext,
  useContext,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type TouchEvent,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';

interface Page {
  items: Photo[];
  more: boolean;
}

interface Replay {
  outputs: Saved[];
  pending: number;
  error?: string | null;
}

export interface Timeline extends Page {
  serverUrl: string;
  userName: string;
  version: string;
  scope: string;
  offline: boolean;
  connectionError?: string | null;
}

function groupDays(items: Photo[]) {
  const days = new Map<string, Photo[]>();
  for (const photo of items) {
    const day =
      photo.fileCreatedAt && Number.isFinite(Date.parse(photo.fileCreatedAt)) ? photo.fileCreatedAt.slice(0, 10) : '';
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(photo);
  }
  return days;
}

function firstPage(timeline: Timeline, filtered: boolean) {
  return {
    source: timeline,
    items: filtered ? [] : timeline.items,
    more: filtered || timeline.more,
    page: filtered ? 0 : 1,
    month: '',
  };
}

const StackContext = createContext<{ stacks: Map<string, Saved>; applySaved: (saved: Saved) => void } | null>(null);

export function ImmichStacks({ timeline, children }: { timeline: Timeline; children: ReactNode }) {
  const [stacks, setStacks] = useState(new Map<string, Saved>());
  const [source, setSource] = useState(timeline);
  if (source !== timeline) {
    setSource(timeline);
    setStacks(new Map());
  }
  useEffect(() => {
    let active = true;
    void invoke<Saved[]>('mobile_immich_stacks', { scope: timeline.scope })
      .then((results) => {
        if (!active) return;
        setStacks((current) => {
          const next = new Map(current);
          for (const stack of results) for (const id of stack.members) if (!next.has(id)) next.set(id, stack);
          return next;
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [timeline]);
  const applySaved = useCallback((saved: Saved) => {
    setStacks((current) => {
      const next = new Map(current);
      for (const id of saved.members) next.set(id, saved);
      return next;
    });
  }, []);
  return <StackContext.Provider value={{ stacks, applySaved }}>{children}</StackContext.Provider>;
}

export function ImmichLibrary({
  timeline,
  albumId,
  search,
}: {
  timeline: Timeline;
  albumId?: string;
  search?: SearchSelection;
}) {
  const filtered = !!(albumId || search);
  const { t, i18n } = useTranslation();
  const { scope } = timeline;
  const { stacks, applySaved } = useContext(StackContext)!;
  const [months, setMonths] = useState<string[]>([]);
  const [visibleMonth, setVisibleMonth] = useState('');
  const [result, setResult] = useState(() => firstPage(timeline, filtered));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ month: string; page: number; message: ConnectionError }>();
  const grid = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const generation = useRef(0);

  const [columns, setColumns] = useState<number>();
  const pinch = useRef<{ distance: number; columns: number; tile: HTMLElement; y: number } | null>(null);

  function zoom(event: TouchEvent<HTMLDivElement>) {
    if (event.touches.length !== 2) {
      pinch.current = null;
      return;
    }
    const a = event.touches[0];
    const b = event.touches[1];
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (!pinch.current) {
      const x = (a.clientX + b.clientX) / 2;
      const y = (a.clientY + b.clientY) / 2;
      const tile =
        document.elementFromPoint(x, y)?.closest('button') ??
        document.elementFromPoint(x + 3, y + 3)?.closest('button');
      if (!tile || !event.currentTarget.contains(tile)) return;
      pinch.current = {
        distance,
        columns: Math.round(event.currentTarget.clientWidth / tile.offsetWidth),
        tile,
        y: tile.getBoundingClientRect().top,
      };
    } else {
      const start = pinch.current;
      setColumns(Math.min(8, Math.max(2, Math.round((start.columns * start.distance) / distance))));
    }
  }

  useLayoutEffect(() => {
    const anchor = pinch.current;
    if (anchor) grid.current!.scrollTop += anchor.tile.getBoundingClientRect().top - anchor.y;
  }, [columns]);

  if (result.source !== timeline) {
    setResult(firstPage(timeline, filtered));
    setFailed(undefined);
    setBusy(false);
    setVisibleMonth('');
  }

  useEffect(() => {
    let active = true;
    if (!filtered) {
      void invoke<string[]>('mobile_immich_months', { scope })
        .then((values) => {
          if (active) setMonths(values);
        })
        .catch(() => {
          if (active) setMonths([]);
        });
    }
    return () => {
      active = false;
      generation.current++;
    };
  }, [scope, timeline, filtered]);

  const load = useCallback(
    async (month: string, page: number) => {
      const current = ++generation.current;
      setBusy(true);
      setFailed(undefined);
      try {
        const next = await invoke<Page>('mobile_immich_page', { scope, month: month || null, page, albumId, search });
        if (current !== generation.current) return;
        const previous = page === 1 ? [] : result.items;
        const items = Array.from(new Map([...previous, ...next.items].map((photo) => [photo.id, photo])).values());
        setResult({ source: timeline, items, more: next.more && items.length > previous.length, month, page });
        if (page === 1) {
          grid.current!.scrollTop = 0;
          setVisibleMonth(month);
        }
      } catch (reason) {
        if (current === generation.current) setFailed({ month, page, message: connectionError(reason) });
      } finally {
        if (current === generation.current) setBusy(false);
      }
    },
    [scope, timeline, albumId, search, result.items],
  );

  useEffect(() => {
    if (!end.current || !result.more || failed || busy) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void load(result.month, result.page + 1);
      },
      { root: grid.current, rootMargin: '160px' },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [result, failed, busy, load]);

  function jump(index: number) {
    const month = months[index];
    const target = grid.current!.querySelector<HTMLElement>(`[data-month="${month}"]`);
    if (target) {
      generation.current++;
      setBusy(false);
      setFailed(undefined);
      target.scrollIntoView({ block: 'start' });
      setVisibleMonth(month);
    } else void load(month, 1);
  }

  const [replay, setReplay] = useState<Replay>();
  useEffect(() => {
    if (filtered) return;
    let active = true;
    let running = false;
    let next: boolean | undefined;
    async function run(publish: boolean) {
      if (running) {
        next = next || publish;
        return;
      }
      running = true;
      try {
        const report = await invoke<Replay>('mobile_immich_resume', { scope, publish });
        if (active) {
          report.outputs.forEach(applySaved);
          setReplay(report);
        }
      } catch (reason) {
        if (active) setReplay({ outputs: [], pending: 0, error: String(reason) });
      } finally {
        running = false;
        if (active && next !== undefined) {
          const again = next;
          next = undefined;
          void run(again);
        }
      }
    }
    const resume = () => void run(true);
    const refresh = () => void run(false);
    void run(!timeline.offline);
    window.addEventListener('immich-resume', resume);
    window.addEventListener('immich-pending', refresh);
    return () => {
      active = false;
      window.removeEventListener('immich-resume', resume);
      window.removeEventListener('immich-pending', refresh);
    };
  }, [scope, timeline, filtered, applySaved]);

  const problem = replay?.error || timeline.connectionError;
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long', timeZone: 'UTC' });
  const items = useMemo(
    () =>
      Array.from(
        new Map(
          result.items.map((item) => {
            const photo = stacks.get(item.id)?.cover ?? item;
            return [photo.id, photo];
          }),
        ).values(),
      ),
    [result.items, stacks],
  );
  const days = useMemo(() => (search?.kind === 'smart' ? new Map([['', items]]) : groupDays(items)), [items, search]);
  return (
    <ImmichViewer stacks={stacks} scope={scope} items={items} onSaved={applySaved}>
      {(open) => (
        <div className="relative flex h-full flex-col">
          {timeline.offline && (
            <div role="status" className="px-4 py-1 text-sm text-amber-200">
              {t('immich.sync.offline')}
            </div>
          )}
          {!filtered && (problem || !!replay?.pending) && (
            <button
              className="min-h-12 px-4 text-sm text-amber-200"
              onClick={() => window.dispatchEvent(new Event('immich-retry'))}
            >
              {!!replay?.pending && t('immich.sync.pending', { number: replay.pending }) + ' · '}
              {problem && t(syncError(problem) ?? connectionError(problem)) + ' · '}
              {t('ui.errors.retry')}
            </button>
          )}
          {failed && (
            <button className="min-h-12 text-amber-200" onClick={() => void load(failed.month, failed.page)}>
              {t(failed.message)} · {t('ui.errors.retry')}
            </button>
          )}
          <div
            ref={grid}
            onTouchStart={zoom}
            onTouchMove={zoom}
            onTouchEnd={zoom}
            onTouchCancel={zoom}
            className="min-h-0 flex-1 touch-pan-y overflow-y-auto"
            onScroll={(event) => {
              const area = event.currentTarget.getBoundingClientRect();
              const month = document
                .elementFromPoint(area.left + area.width / 2, area.top + 12)
                ?.closest<HTMLElement>('[data-month]')?.dataset.month;
              if (month) setVisibleMonth(month);
            }}
          >
            {!items.length && !result.more && (
              <p className="p-5 text-zinc-400">
                {t(
                  search
                    ? 'library.search.noResults'
                    : albumId
                      ? 'library.grid.emptyAlbum'
                      : 'library.grid.emptyViews.all',
                )}
              </p>
            )}
            {Array.from(days, ([day, photos]) => (
              <div key={day} data-month={day.slice(0, 7)}>
                {day && <h2 className="px-4 pt-4 pb-2 text-sm font-medium">{dates.format(new Date(day))}</h2>}
                <div
                  className="grid grid-cols-3 gap-0.5 landscape:grid-cols-6"
                  style={{ gridTemplateColumns: columns ? `repeat(${columns},minmax(0,1fr))` : undefined }}
                >
                  {photos.map((photo) => (
                    <div className="relative" key={photo.id}>
                      <button className="block w-full" aria-label={photo.originalFileName} onClick={() => open(photo)}>
                        <Thumbnail scope={scope} photo={photo} />
                      </button>
                      {stacks.has(photo.id) && (
                        <button
                          aria-label={t('mobile.versions.stack')}
                          className="absolute end-0 top-0 grid size-10 place-items-center"
                          onClick={() => open(photo, true)}
                        >
                          <Layers size={23} className="rounded bg-black/60 p-0.5 text-white" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            <div ref={end} className="h-px" />
          </div>
          {busy && (
            <LoaderCircle className="pointer-events-none absolute bottom-4 left-1/2 animate-spin text-amber-300" />
          )}
          {months.length > 1 && <TimeRail months={months} visibleMonth={visibleMonth} jump={jump} />}
        </div>
      )}
    </ImmichViewer>
  );
}

function TimeRail({
  months,
  visibleMonth,
  jump,
}: {
  months: string[];
  visibleMonth: string;
  jump: (index: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const [drag, setDrag] = useState<number>();
  const selected = drag ?? Math.max(0, months.indexOf(visibleMonth));
  const monthLabel =
    months[selected] &&
    new Date(months[selected] + '-01T00:00:00Z').toLocaleDateString(i18n.language, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  return (
    <>
      {drag !== undefined && (
        <output
          className="pointer-events-none absolute right-11 rounded-xl bg-zinc-900/95 px-4 py-2 text-sm text-amber-200"
          style={{ top: `${5 + (80 * selected) / (months.length - 1)}%` }}
        >
          {monthLabel}
        </output>
      )}
      <input
        type="range"
        dir="ltr"
        aria-label={t('immich.section.timeline')}
        aria-valuetext={monthLabel}
        className="absolute top-[5%] right-0 h-[90%] w-8 touch-none accent-amber-300 opacity-60 [writing-mode:vertical-lr] active:opacity-100"
        min={0}
        max={months.length - 1}
        value={selected}
        onPointerDown={() => setDrag(selected)}
        onPointerUp={(event) => {
          setDrag(undefined);
          jump(event.currentTarget.valueAsNumber);
        }}
        onPointerCancel={() => setDrag(undefined)}
        onChange={(event) =>
          drag === undefined ? jump(event.currentTarget.valueAsNumber) : setDrag(event.currentTarget.valueAsNumber)
        }
      />
    </>
  );
}

export type ConnectionError =
  | 'mobile.discovery.unavailable'
  | 'immich.section.error'
  | `mobile.connection.${'unauthorized' | 'forbidden' | 'storage' | 'version'}`;

export function connectionError(reason: unknown): ConnectionError {
  switch (reason) {
    case 'unavailable':
      return 'mobile.discovery.unavailable';
    case 'unauthorized':
    case 'forbidden':
    case 'storage':
    case 'version':
      return `mobile.connection.${reason}`;
    default:
      return 'immich.section.error';
  }
}

interface ProfileProps {
  serverUrl: string;
  timeline?: Timeline;
  error?: ConnectionError;
  busy: boolean;
  onConnect: (serverUrl: string, apiKey: string) => void;
  onLocal: () => void;
}

export function ImmichProfile({ serverUrl, timeline, error, busy, onConnect, onLocal }: ProfileProps) {
  const { t } = useTranslation();
  const [address, setAddress] = useState(serverUrl);
  const inputStyle =
    'mt-2 block min-h-12 w-full rounded-xl border border-white/10 bg-white/5 px-4 text-base text-white focus:border-amber-300';
  return (
    <form
      className="mx-auto flex max-w-md flex-col gap-5 p-5 text-sm text-zinc-300"
      onSubmit={(event) => {
        event.preventDefault();
        const key = new FormData(event.currentTarget).get('key') as string;
        onConnect(address.trim(), key.trim());
      }}
    >
      <h2 className="text-xl font-medium text-white">{t('immich.settings.title')}</h2>
      {timeline && (
        <p className="break-words text-amber-200">
          {timeline.offline
            ? timeline.userName + ' · ' + t('immich.sync.offline')
            : t('immich.settings.connected', { user: timeline.userName, version: timeline.version })}
        </p>
      )}
      <MobileDiagnostics />
      {timeline && <OriginalCache key={timeline.scope} scope={timeline.scope} />}
      <label>
        {t('immich.settings.serverUrl')}
        <input
          required
          disabled={busy}
          type="url"
          dir="ltr"
          autoCapitalize="none"
          spellCheck={false}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          className={inputStyle}
        />
      </label>
      <label>
        {t('immich.settings.apiKey')}
        <input
          key={address}
          required={!serverUrl || address.trim() !== serverUrl}
          disabled={busy}
          type="password"
          dir="ltr"
          autoComplete="off"
          name="key"
          placeholder={serverUrl && address.trim() === serverUrl ? '••••••••' : ''}
          className={inputStyle}
        />
      </label>
      {error && (
        <p role="alert" className="text-red-300">
          {t(error)}
        </p>
      )}
      <button
        disabled={busy}
        className="flex min-h-12 items-center justify-center gap-2 rounded-full bg-amber-300 px-4 font-semibold text-black disabled:opacity-60"
      >
        {busy ? (
          <LoaderCircle className="animate-spin" />
        ) : (
          t('immich.settings.test') + ' · ' + t('immich.settings.save')
        )}
      </button>
      <button type="button" className="min-h-12 text-amber-200" onClick={onLocal}>
        {t('mobile.local')}
      </button>
    </form>
  );
}

interface Cache {
  limit: number;
  bytes: number;
}

function OriginalCache({ scope }: { scope: string }) {
  const { t } = useTranslation();
  const [cache, setCache] = useState<Cache>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const update = useCallback(
    async (limit?: number, clear = false) => {
      setBusy(true);
      setFailed(false);
      try {
        setCache(await invoke<Cache>('mobile_immich_cache', { scope, limit, clear }));
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    },
    [scope],
  );
  useEffect(() => {
    void update();
  }, [update]);
  return (
    <fieldset disabled={busy} className="rounded-2xl bg-white/5 px-4 py-3">
      <p>{t('settings.data.storage.immichDesc')}</p>
      {cache && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label>
            {t('settings.data.limit')}{' '}
            <select
              className="min-h-12 bg-zinc-900 p-2"
              value={cache.limit}
              onChange={(event) => void update(Number(event.target.value))}
            >
              {Array.from(new Set([1, 2, 5, 10, 20, 50, 100, cache.limit]))
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>
                    {n} {t('export.bytes.gb')}
                  </option>
                ))}
            </select>
          </label>
          <button type="button" className="min-h-12 text-amber-200" onClick={() => void update(undefined, true)}>
            {t('settings.data.clear')} · {formatBytes(cache.bytes, t, 1)}
          </button>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-red-300">
          {t('mobile.editor.saveFailed')}
        </p>
      )}
    </fieldset>
  );
}
