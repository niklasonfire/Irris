import { Check, ChevronRight, Minus, Star } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { actionTarget, displayLocal, type GalleryItem } from './gallery';
import { CopyChoice, eligibleCopies, MatchScreen } from './MatchInfo';
import { Thumbnail } from './ImmichThumbnail';
import { selectionName, type SelectionTools } from './SelectionTools';
import type { Rating, Ratings } from './useRatings';

export function MixedRating({
  scope,
  items,
  rating,
  local,
  close,
}: {
  scope: string;
  items: GalleryItem[];
  rating: Ratings;
  local?: SelectionTools;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<Rating>();
  const [reviewed, setReviewed] = useState<string>();
  const [choosing, setChoosing] = useState<string>();
  const [changed, setChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const ids = new Set(rating.eligible.map((photo) => photo.id));
  const eligible: GalleryItem[] = [];
  const skipped: GalleryItem[] = [];
  for (const item of items) (ids.has(actionTarget(item)?.id ?? '') ? eligible : skipped).push(item);
  const choice = items.find((item) => item.key === choosing);
  const plan = JSON.stringify([scope, ...[...ids].sort()]);
  const live = useRef<string>(plan);
  useLayoutEffect(() => {
    live.current = plan;
    return () => {
      live.current = '';
    };
  }, [plan]);
  async function submit() {
    if (picked === undefined || saving || rating.disabled) return;
    if (reviewed && reviewed !== plan) {
      setChanged(true);
      setReviewed(plan);
      return;
    }
    setSaving(true);
    try {
      if (!(await rating.revalidate()) || live.current !== plan) {
        setChanged(true);
        setReviewed(undefined);
        return;
      }
      close();
      await rating.rate(picked);
    } finally {
      setSaving(false);
    }
  }
  function preview(item: GalleryItem, wide = false) {
    const image = displayLocal(item);
    const photo = actionTarget(item) ?? item.remote;
    return (
      <div inert className={'relative w-full overflow-hidden bg-panel ' + (wide ? 'aspect-[5/3]' : 'aspect-square')}>
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2">
          {image && local?.tile ? local.tile(image) : photo && <Thumbnail scope={scope} photo={photo} />}
        </div>
      </div>
    );
  }
  function reason(item: GalleryItem) {
    if (eligibleCopies(item.match).length && !item.match?.target) return t('mobile.connection.ambiguous');
    if (item.match?.state === 'unchecked' || item.match?.state === 'tentative') return t('mobile.connection.checking');
    if (item.remote) return t('mobile.connection.readOnly');
    return t('mobile.connection.device-only');
  }
  return (
    <MatchScreen
      title={t('mobile.rating.rate')}
      subtitle={t('mobile.connection.mixedCount', { number: eligible.length, total: items.length })}
      close={close}
      footer={
        <>
          <p>{t('mobile.connection.noUpload')}</p>
          {changed && <p role="alert">{t('mobile.connection.recheck')}</p>}
          <button
            className="primary-button w-full bg-marker text-canvas disabled:opacity-45"
            onClick={() => void submit()}
            disabled={!picked || saving || rating.disabled}
          >
            {t(eligible.length === 1 ? 'mobile.connection.rateOne' : 'mobile.connection.rateSelected', {
              number: eligible.length,
            })}
          </button>
        </>
      }
    >
      <div className="grid grid-cols-2 divide-x divide-line">
        <section>
          <h3 className="flex items-center gap-1 bg-green-400/10 px-2 py-3 text-sm font-semibold text-green-200">
            <Check size={18} />
            {t('mobile.connection.eligible')} · {eligible.length}
          </h3>
          <div className={eligible.length > 2 ? 'grid grid-cols-2 gap-0.5' : 'grid gap-0.5'}>
            {eligible.map((item) => (
              <div key={item.key} aria-label={selectionName(item, local)}>
                {preview(item, eligible.length <= 2)}
              </div>
            ))}
          </div>
        </section>
        <section>
          <h3 className="flex items-center gap-1 bg-panel px-2 py-3 text-sm font-semibold text-muted">
            <Minus size={18} />
            {t('mobile.connection.skipped')} · {skipped.length}
          </h3>
          {skipped.map((item) => (
            <div key={item.key} className="flex items-center gap-2 p-2 text-sm">
              <div className="w-10 shrink-0">{preview(item)}</div>
              <span>{reason(item)}</span>
            </div>
          ))}
        </section>
      </div>
      {skipped
        .filter((item) => eligibleCopies(item.match).length && !item.match?.target)
        .map((item) => (
          <button
            key={item.key}
            className="flex min-h-touch w-full items-center gap-3 border-t border-line p-gutter text-start"
            aria-label={t('mobile.connection.ambiguous')}
            onClick={() => setChoosing(item.key)}
          >
            <div className="w-12 shrink-0">{preview(item)}</div>
            <span className="min-w-0 flex-1">
              <b className="text-marker">{t('mobile.connection.ambiguous')}</b>
              <small className="block truncate text-muted">{selectionName(item, local)}</small>
            </span>
            <ChevronRight size={22} />
          </button>
        ))}
      <div className="flex w-full justify-evenly py-2">
        {([1, 2, 3, 4, 5] as const).map((n) => (
          <button
            key={n}
            className="grid size-touch place-items-center text-marker"
            aria-label={t('contextMenus.editor.ratingLabel', { count: n })}
            aria-pressed={picked === n}
            onClick={() => {
              setPicked(n);
              setReviewed(plan);
              setChanged(false);
            }}
          >
            <Star fill={n <= (picked ?? 0) ? 'currentColor' : 'none'} />
          </button>
        ))}
      </div>
      {choice?.match && <CopyChoice match={choice.match} scope={scope} close={() => setChoosing(undefined)} />}
    </MatchScreen>
  );
}
