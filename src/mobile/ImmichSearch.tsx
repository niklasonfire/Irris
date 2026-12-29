import { LoaderCircle, MapPin, Users, ArrowLeft, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Thumbnail } from './ImmichThumbnail';
import { ImmichLibrary, connectionError, type ConnectionError, type Timeline } from './ImmichLibrary';

export interface SearchSelection {
  kind: 'smart' | 'person' | 'city';
  value: string;
  label: string;
}

interface Props {
  timeline: Timeline;
  selection?: SearchSelection;
  onSelect: (selection?: SearchSelection) => void;
}

export default function ImmichSearch({ timeline, selection, onSelect }: Props) {
  const { t } = useTranslation();
  const [category, setCategory] = useState<'person' | 'city'>();
  if (timeline.offline && !selection)
    return (
      <p role="status" className="p-5 text-accent">
        {t('immich.sync.offline')}
      </p>
    );
  return (
    <>
      <div className="h-full overflow-y-auto p-4" hidden={!!selection}>
        <form
          className="flex items-center rounded-control bg-control ps-5"
          onSubmit={(event) => {
            event.preventDefault();
            const value = String(new FormData(event.currentTarget).get('query')).trim();
            if (value) onSelect({ kind: 'smart', value, label: value });
          }}
        >
          <input
            className="min-h-touch min-w-0 flex-1 bg-transparent"
            type="search"
            enterKeyHint="search"
            required
            name="query"
            placeholder={t('mobile.discovery.prompt')}
            aria-label={t('mobile.discovery.prompt')}
          />
          <button className="icon-button text-accent" aria-label={t('mobile.search')}>
            <Search />
          </button>
        </form>
        <div className="my-4 flex flex-wrap gap-2">
          {(
            [
              ['person', Users, t('contextMenus.albumIcons.people')],
              ['city', MapPin, t('library.navigator.facets.places')],
            ] as const
          ).map(([kind, Icon, label]) => (
            <button
              key={kind}
              aria-pressed={kind === category}
              className="mode-button flex items-center gap-2"
              onClick={() => setCategory(kind)}
            >
              <Icon size={20} />
              {label}
            </button>
          ))}
        </div>
        {category && <Directory key={category} scope={timeline.scope} category={category} onSelect={onSelect} />}
      </div>
      {selection && (
        <div className="flex h-full flex-col">
          <div className="flex items-center gap-2 px-2">
            <button
              className="grid size-12 shrink-0 place-items-center"
              aria-label={t('video.nesting.back')}
              onClick={() => onSelect()}
            >
              <ArrowLeft className="rtl:rotate-180" />
            </button>
            <h2 className="truncate text-lg font-medium">{selection.label}</h2>
          </div>
          <div className="min-h-0 flex-1">
            <ImmichLibrary timeline={timeline} search={selection} />
          </div>
        </div>
      )}
    </>
  );
}

interface Person {
  id: string;
  name: string;
  updatedAt: string | null;
}
interface People {
  people: Person[];
  hasNextPage: boolean;
}

function Directory({
  scope,
  category,
  onSelect,
}: {
  scope: string;
  category: 'person' | 'city';
  onSelect: Props['onSelect'];
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [entries, setEntries] = useState<People>({ people: [], hasNextPage: false });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<ConnectionError>();
  const [filter, setFilter] = useState('');
  useEffect(() => {
    if (!busy) return;
    let active = true;
    async function load() {
      try {
        const result =
          category === 'person'
            ? await invoke<People>('mobile_immich_people', { scope, page })
            : {
                people: (await invoke<string[]>('mobile_immich_cities', { scope })).map((name) => ({
                  name,
                  id: name,
                  updatedAt: null,
                })),
                hasNextPage: false,
              };
        if (active)
          setEntries((prev) => ({ people: [...prev.people, ...result.people], hasNextPage: result.hasNextPage }));
      } catch (reason) {
        if (active) setError(connectionError(reason));
      } finally {
        if (active) setBusy(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [scope, category, page, busy]);
  const places = category === 'city';
  const matches = entries.people.filter((item) =>
    item.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
  );
  return (
    <>
      {places && entries.people.length > 0 && (
        <input
          className="mb-2 min-h-touch w-full rounded-control bg-white/5 px-4"
          aria-label={t('library.navigator.facets.places')}
          placeholder={t('library.navigator.facets.places')}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      )}
      <div className={places ? 'grid landscape:grid-cols-2' : 'grid grid-cols-3 gap-3 landscape:grid-cols-6'}>
        {matches.map(({ id, name, updatedAt }, index) => {
          const label = name || t('contextMenus.albumIcons.person') + ' ' + (index + 1);
          return (
            <button
              key={id}
              aria-label={label}
              onClick={() => onSelect({ kind: category, value: id, label })}
              className={places ? 'flex min-h-touch items-center gap-3 border-b border-white/5 text-start' : 'min-w-0'}
            >
              {places ? (
                <MapPin size={18} className="shrink-0 text-muted" />
              ) : (
                <div className="overflow-hidden rounded-full">
                  <Thumbnail scope={scope} person photo={{ id, version: updatedAt ?? '', originalFileName: label }} />
                </div>
              )}
              <span className="block truncate py-1">{label}</span>
            </button>
          );
        })}
      </div>
      {busy ? (
        <LoaderCircle aria-label={t('immich.settings.working')} className="mx-auto mt-8 animate-spin text-accent" />
      ) : error ? (
        <button
          className="min-h-touch text-accent"
          onClick={() => {
            setError(undefined);
            setBusy(true);
          }}
        >
          {t(error)} · {t('ui.errors.retry')}
        </button>
      ) : entries.hasNextPage ? (
        <button
          className="min-h-touch w-full text-accent"
          onClick={() => {
            setPage(page + 1);
            setBusy(true);
          }}
        >
          {t('ui.toolbar.more')}
        </button>
      ) : (
        !matches.length && <p className="py-4 text-muted">{t('library.search.noResults')}</p>
      )}
    </>
  );
}
