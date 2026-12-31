import { ArrowLeft, Circle, CircleCheck } from 'lucide-react';
import { createContext, useContext, type RefObject, useLayoutEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { displayLocal, type GalleryItem } from './gallery';
import { ImmichActions } from './ImmichActions';
import type { SelectionTools } from './SelectionTools';
import { useSelectionGesture } from './useSelectionGesture';

export const SelectionMode = createContext<(selecting: boolean) => void>(() => {});

function remoteTarget(item: GalleryItem) {
  return item.uncertainMatch ? [] : (item.remote ?? []);
}

export function useImmichSelection(
  days: Map<string, GalleryItem[]>,
  grid: RefObject<HTMLDivElement | null>,
  local?: SelectionTools,
) {
  const { t } = useTranslation();
  const setSelecting = useContext(SelectionMode);
  const [picked, setPicked] = useState<Set<string>>();
  const selecting = !!picked;
  const items = useMemo(() => Array.from(days.values()).flat(), [days]);
  const available = useMemo(() => items.flatMap(remoteTarget), [items]);
  const enteringSelection = useSelectionGesture(grid, items, picked, setPicked);
  const selectedItems = useMemo(() => items.filter(({ key }) => picked?.has(key)), [items, picked]);
  const photos = useMemo(() => selectedItems.flatMap(remoteTarget), [selectedItems]);
  if (picked && (!items.length || (picked.size && !selectedItems.length))) setPicked(undefined);

  useLayoutEffect(() => {
    if (!selecting) return;
    function back(event: Event) {
      if (
        event.defaultPrevented ||
        grid.current?.closest('[inert]') ||
        grid.current?.parentElement?.querySelector('dialog[open]')
      )
        return;
      event.preventDefault();
      setPicked(undefined);
    }
    setSelecting(true);
    window.addEventListener('mobile-back', back);
    return () => {
      setSelecting(false);
      window.removeEventListener('mobile-back', back);
    };
  }, [selecting, setSelecting, grid]);

  const all = items.length === selectedItems.length;
  return {
    selecting,
    available,
    hideControls: selecting && !enteringSelection,
    header: selecting && (
      <div className="screen-header">
        <button className="icon-button" aria-label={t('video.nesting.back')} onClick={() => setPicked(undefined)}>
          <ArrowLeft className="rtl:rotate-180" />
        </button>
        <h2 className="flex-1 truncate">{t('mobile.selection.count', { number: selectedItems.length })}</h2>
        <button
          className="mode-button"
          aria-label={t(all ? 'library.header.deselectAll' : 'library.header.selectAll')}
          onClick={() => setPicked(new Set(all ? [] : items.map(({ key }) => key)))}
        >
          {t(all ? 'library.culling.none' : 'video.mediaPool.all')}
        </button>
      </div>
    ),
    tile(item: GalleryItem) {
      if (!picked) return null;
      const { key } = item;
      const path = displayLocal(item)?.path;
      const name = path
        ? (local?.devices?.get(path)?.name ?? path.slice(path.lastIndexOf('/') + 1))
        : item.remote?.originalFileName;
      const selected = picked.has(key);
      const Mark = selected ? CircleCheck : Circle;
      return (
        <button
          aria-pressed={selected}
          aria-label={name}
          className="absolute inset-0 rounded-none bg-transparent [-webkit-tap-highlight-color:transparent] aria-pressed:outline-3 aria-pressed:-outline-offset-3 aria-pressed:outline-marker"
          onClick={() => {
            const next = new Set(picked);
            if (selected) next.delete(key);
            else next.add(key);
            setPicked(next);
          }}
        >
          <Mark
            size={23}
            className={
              'absolute end-1.5 top-1.5 rounded-full bg-black/50 ' +
              (selected ? 'fill-marker text-canvas' : 'text-white')
            }
          />
        </button>
      );
    },
    actions: (scope: string, offline?: boolean, albumId?: string) =>
      selecting &&
      (selectedItems.length ? (
        <ImmichActions
          scope={scope}
          photos={photos}
          items={selectedItems}
          local={local}
          finish={() => setPicked(undefined)}
          offline={offline}
          albumId={albumId}
        />
      ) : (
        <p className="bottom-bar flex px-gutter text-sm text-muted">{t('mobile.selection.hint')}</p>
      )),
  };
}
