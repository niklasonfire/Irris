import { Check, ChevronsRight, Film, Flag, Star } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionFeedback } from './ImmichActionUI';
import type { Photo } from './ImmichThumbnail';
import type { Rating, Ratings } from './useRatings';

export interface Review {
  active: boolean;
  auto: boolean;
  rating: Ratings;
  toggle: () => void;
  toggleAuto: () => void;
  advance?: () => void;
  choose: (photo: Photo) => void;
  scope: string;
  offline?: boolean;
  strip: Photo[];
  current: string;
  thumbnail: (photo: Photo) => ReactNode;
}

function useRatingLabel() {
  const { t } = useTranslation();
  return (value: Rating) =>
    value === -1
      ? t('contextMenus.editor.flagReject')
      : value === 0
        ? t('contextMenus.editor.noRating')
        : t('contextMenus.editor.ratingLabel', { count: value });
}

export function RatingFeedback({
  rating,
  selection,
  sharedError,
}: {
  rating: Ratings;
  selection: boolean;
  sharedError: boolean;
}) {
  const label = useRatingLabel();
  const { t } = useTranslation();
  const { last } = rating;
  if (rating.error && !sharedError)
    return (
      <ActionFeedback
        error
        message={t(rating.error)}
        failed={rating.failed}
        retry={rating.retry}
        undo={last ? rating.undo : undefined}
      />
    );
  if (!last && !rating.pending) return null;
  const message = rating.pending ? t('mobile.sync.pending') : label(last!.after);
  return (
    <ActionFeedback
      message={selection || !last ? message : message + ' · ' + last.photo.originalFileName}
      undo={last ? rating.undo : undefined}
    />
  );
}

function RatingMark({ value }: { value?: Rating }) {
  const label = useRatingLabel();
  if (value === undefined) return <Star aria-hidden size={16} />;
  const Icon = value === -1 ? Flag : Star;
  return (
    <span role="img" aria-label={label(value)} className="flex items-center gap-1">
      <Icon aria-hidden size={16} fill={value ? 'currentColor' : 'none'} />
      {value > 0 && value}
    </span>
  );
}

interface StarProps {
  rating: Ratings;
  rate: (rating: Rating) => void;
}

export function Stars({ rating, rate }: StarProps) {
  const label = useRatingLabel();
  return (
    <div className="rating-stars flex w-full justify-center">
      {([1, 2, 3, 4, 5] as const).map((count) => (
        <button
          key={count}
          className="grid min-h-touch w-[52px] place-items-center"
          aria-pressed={rating.value === count}
          aria-busy={rating.reading}
          data-reading={rating.reading}
          aria-label={label(count)}
          disabled={rating.disabled}
          onClick={() => rate(rating.value === count ? 0 : count)}
        >
          <Star
            aria-hidden
            size={26}
            className={(rating.value ?? 0) >= count ? 'text-marker' : ''}
            fill={(rating.value ?? 0) >= count ? 'currentColor' : 'none'}
          />
        </button>
      ))}
    </div>
  );
}

export function RatingControls({
  photo,
  review,
  rate,
  children,
}: {
  photo: Photo;
  review: Review;
  rate: StarProps['rate'];
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { active, auto, rating } = review;
  const current = review.current ?? photo.id;
  return (
    <div className={'w-full shrink-0 text-sm' + (active ? ' review-controls' : '')}>
      <div className="review-context min-h-touch items-center gap-2">
        {active ? (
          <button
            role="switch"
            aria-checked={auto}
            className="flex min-h-touch items-center gap-1.5 [overflow-wrap:anywhere]"
            onClick={review.toggleAuto}
          >
            <ChevronsRight aria-hidden size={20} className="shrink-0 rtl:rotate-180" />
            <span className="review-label">{t('mobile.rating.auto')}</span>
            <span
              className={
                'flex h-5 w-8 shrink-0 items-center rounded-full p-0.5 ' + (auto ? 'justify-end bg-marker' : 'bg-muted')
              }
            >
              <span className="size-4 rounded-full bg-canvas" />
            </span>
          </button>
        ) : (
          <>
            <RatingMark value={rating.value} />
            {children}
          </>
        )}
        <button
          className="ms-auto flex min-h-touch shrink-0 items-center gap-1 rounded-xl bg-panel px-3"
          onClick={review.toggle}
        >
          {active ? <Check aria-hidden size={18} /> : <Film aria-hidden size={18} />}
          <span className="review-label">{t(active ? 'modals.collage.done' : 'mobile.rating.review')}</span>
        </button>
      </div>
      {active && (
        <>
          <div className="review-film w-full gap-1 overflow-x-auto py-1">
            {review.strip.map((item) => (
              <button
                key={item.id}
                aria-label={item.originalFileName}
                aria-current={item.id === current}
                className="size-[52px] shrink-0 overflow-hidden rounded-control border-2 border-transparent aria-current:border-marker"
                ref={(node) => {
                  if (item.id === current) node?.scrollIntoView({ block: 'nearest', inline: 'center' });
                }}
                onClick={() => review.choose(item)}
              >
                {review.thumbnail(item)}
              </button>
            ))}
          </div>
          <Stars rating={rating} rate={rate} />
        </>
      )}
    </div>
  );
}
