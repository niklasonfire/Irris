import { ArrowLeft, CircleCheck } from 'lucide-react';
import { createContext, useContext, type RefObject, useLayoutEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GalleryItem } from './gallery';
import { ImmichActions } from './ImmichActions';
import { useSelectionGesture } from './useSelectionGesture';

export const SelectionMode = createContext<(selecting: boolean) => void>(() => {});

export function useImmichSelection(
  days: Map<string, GalleryItem[]>,
  grid: RefObject<HTMLDivElement | null>,
  localSelection: boolean,
) {
  const { t } = useTranslation();
  const setSelecting = useContext(SelectionMode);
  const [picked, setPicked] = useState<Set<string>>();
  const selecting = !!picked;
  const available = useMemo(
    () =>
      Array.from(days.values()).flatMap((items) =>
        items.flatMap((item) => (item.uncertainMatch ? [] : (item.remote ?? []))),
      ),
    [days],
  );
  const enteringSelection = useSelectionGesture(grid, available, picked, setPicked, localSelection);
  if (picked && available.length === 0) setPicked(undefined);
  const photos = useMemo(() => available.filter(({ id }) => picked?.has(id)), [available, picked]);

  useLayoutEffect(() => {
    if (!selecting) return;
    function back(event: Event) {
      event.preventDefault();
      setPicked(undefined);
    }
    setSelecting(true);
    window.addEventListener('mobile-back', back);
    return () => {
      setSelecting(false);
      window.removeEventListener('mobile-back', back);
    };
  }, [selecting, setSelecting]);

  const all = available.length === photos.length;
  return {
    selecting,
    available,
    hideControls: selecting && !enteringSelection,
    header: selecting && (
      <div className="screen-header">
        <button className="icon-button" aria-label={t('video.nesting.back')} onClick={() => setPicked(undefined)}>
          <ArrowLeft className="rtl:rotate-180" />
        </button>
        <h2 className="flex-1 truncate">{t('mobile.selection.count', { number: photos.length })}</h2>
        <button
          className="mode-button"
          aria-label={t(all ? 'library.header.deselectAll' : 'library.header.selectAll')}
          onClick={() => setPicked(new Set(all ? [] : available.map(({ id }) => id)))}
        >
          {t(all ? 'library.culling.none' : 'video.mediaPool.all')}
        </button>
      </div>
    ),
    tile({ remote, uncertainMatch }: GalleryItem) {
      if (!picked) return null;
      if (!remote || uncertainMatch) return <div className="absolute inset-0 bg-black/50" />;
      const selected = picked.has(remote.id);
      return (
        <button
          aria-pressed={selected}
          aria-label={remote.originalFileName}
          className="absolute inset-0 rounded-none bg-transparent [-webkit-tap-highlight-color:transparent] aria-pressed:outline-3 aria-pressed:-outline-offset-3 aria-pressed:outline-marker"
          onClick={() => {
            const next = new Set(picked);
            if (selected) next.delete(remote.id);
            else next.add(remote.id);
            setPicked(next);
          }}
        >
          <CircleCheck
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
      (photos.length ? (
        <ImmichActions scope={scope} photos={photos} offline={offline} albumId={albumId} />
      ) : (
        <p className="bottom-bar flex px-gutter text-sm text-muted">{t('mobile.selection.hint')}</p>
      )),
  };
}
