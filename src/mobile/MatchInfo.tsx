import { usePendingChanges, type Pending } from './immichMutations';
import { resolveRating } from './useRatings';
import { invoke } from '@tauri-apps/api/core';
import { ArrowLeft, ChevronRight, Circle, CircleCheck, CloudCheck, CloudOff, Star } from 'lucide-react';
import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { GalleryItem, PhotoMatch } from './gallery';
import { Thumbnail } from './ImmichThumbnail';

export function MatchScreen({
  title,
  subtitle,
  close,
  children,
  footer,
}: {
  title: string;
  subtitle?: string;
  close: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useEffectEvent(close);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    function back(event: Event) {
      if (node.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    }
    window.addEventListener('mobile-back', back, true);
    return () => {
      node.close();
      window.removeEventListener('mobile-back', back, true);
    };
  }, []);
  return (
    <dialog
      data-match
      ref={dialog}
      aria-label={title}
      className="safe-area fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none flex-col overflow-hidden bg-canvas text-start text-ink open:flex [overflow-wrap:anywhere]"
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="screen-header">
        <button className="icon-button" aria-label={t('video.nesting.back')} onClick={close}>
          <ArrowLeft size={23} />
        </button>
        <div className="min-w-0">
          <h2 className="font-bold">{title}</h2>
          {subtitle && <div className="truncate text-sm text-muted">{subtitle}</div>}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      <div className="flex max-h-[45dvh] shrink-0 flex-col gap-2 overflow-y-auto border-t border-line bg-panel p-gutter text-center text-sm text-muted">
        {footer}
      </div>
    </dialog>
  );
}

export function eligibleCopies(match?: PhotoMatch) {
  return match?.checksum
    ? match.candidates.filter(
        (copy) =>
          copy.checksum === match.checksum &&
          copy.owned &&
          !copy.edited &&
          (copy.state === 'timeline' || copy.state === 'archive'),
      )
    : [];
}

export function CopyChoice({ match, scope, close }: { match: PhotoMatch; scope: string; close: () => void }) {
  const { t, i18n } = useTranslation();
  const candidates = eligibleCopies(match);
  const [picked, setPicked] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const selection = candidates.find((copy) => copy.id === picked);
  async function save() {
    if (!selection || busy) return;
    setBusy(true);
    try {
      await invoke('mobile_immich_preference', {
        scope,
        checksum: match.checksum,
        assetId: selection.id,
        candidates: candidates.map((c) => c.id).sort(),
      });
      window.dispatchEvent(new CustomEvent('immich-preference', { detail: scope }));
      close();
    } catch {
      setFailed(true);
      setBusy(false);
      window.dispatchEvent(new CustomEvent('immich-preference', { detail: scope }));
    }
  }
  return (
    <MatchScreen
      title={t('mobile.connection.ambiguous')}
      subtitle={candidates[0]?.originalFileName}
      close={close}
      footer={
        <>
          <p>{t('mobile.connection.choiceHint')}</p>
          {failed && (
            <p role="alert" className="text-error">
              {t('mobile.connection.recheck')}
            </p>
          )}
          <button
            className="primary-button w-full bg-marker text-canvas disabled:opacity-45"
            disabled={!selection || busy}
            onClick={() => void save()}
          >
            {t('mobile.connection.useCopy')}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-gutter">
        <p>{t('mobile.connection.chooseHint')}</p>
        {candidates.map((copy, index) => {
          const chosen = copy === selection;
          const Mark = chosen ? CircleCheck : Circle;
          const date = copy.fileCreatedAt ? new Date(copy.fileCreatedAt) : null;
          return (
            <button
              key={copy.id}
              className="relative flex min-h-48 items-end overflow-hidden rounded-lg p-4 text-start text-white"
              aria-pressed={chosen}
              onClick={() => {
                setPicked(copy.id);
                setFailed(false);
              }}
            >
              <div className="absolute inset-x-0 top-1/2 -translate-y-1/2">
                <Thumbnail photo={copy} scope={scope} />
              </div>
              <div className="absolute inset-0 bg-linear-to-b from-transparent to-black/90" />
              <span className="relative min-w-0 flex-1">
                <b className="block">{copy.albums?.join(' · ') || copy.originalFileName}</b>
                <span className="block text-sm">
                  {copy.albums?.length
                    ? copy.originalFileName
                    : t('mobile.connection.copyNumber', { number: index + 1 })}
                  {date && Number.isFinite(date.getTime()) && ' · ' + date.toLocaleDateString(i18n.language)}
                </span>
                {copy.rating != null && (
                  <span className="block text-sm">
                    {copy.rating > 0
                      ? t('contextMenus.editor.ratingLabel', { count: copy.rating })
                      : t(copy.rating === -1 ? 'contextMenus.editor.flagReject' : 'contextMenus.editor.noRating')}
                  </span>
                )}
              </span>
              <Mark className={'relative self-center ' + (chosen ? 'text-marker' : '')} size={26} />
            </button>
          );
        })}
      </div>
    </MatchScreen>
  );
}

export function MatchInfo({ item, scope }: { item?: GalleryItem; scope: string }) {
  const { t } = useTranslation();
  const [choosing, setChoosing] = useState(false);
  const match = item?.match;
  const target = match?.target ?? (!match ? item?.remote : undefined);
  const conflict = usePendingChanges(scope).find(
    (c) => c.action === 'rating' && c.assetId === target?.id && c.conflict !== undefined,
  );
  if (!match) return conflict ? <RatingConflict change={conflict} /> : null;
  const Icon = match.backedUp ? CloudCheck : CloudOff;
  const canChoose = eligibleCopies(match).length > 0;
  return (
    <>
      <div className="flex items-center gap-3 border-b border-line py-4">
        <Icon className="shrink-0" size={22} />
        <div>
          {t(`mobile.connection.${match.state}`)}
          <div className="text-sm text-muted">
            {t(
              match.backedUp
                ? 'mobile.connection.backed'
                : match.backedUp === false
                  ? 'mobile.connection.noBackup'
                  : 'mobile.connection.unknownBackup',
            )}
          </div>
        </div>
      </div>
      {canChoose && (
        <button
          className="flex min-h-touch w-full items-center gap-3 border-b border-line py-4 text-start"
          onClick={() => setChoosing(true)}
        >
          <Star className="shrink-0" size={22} />
          <span className="min-w-0 flex-1">
            {t('mobile.connection.ratingTarget')}
            <small className="block text-muted">
              {match.target?.originalFileName ?? t('mobile.connection.ambiguous')}
            </small>
          </span>
          <ChevronRight size={18} />
        </button>
      )}
      {conflict && <RatingConflict change={conflict} />}
      {choosing && canChoose && <CopyChoice match={match} scope={scope} close={() => setChoosing(false)} />}
    </>
  );
}

export function RatingConflict({ change, account = false }: { change: Pending<number | boolean>; account?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [local, setLocal] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = (n: number) =>
    n > 0
      ? t('contextMenus.editor.ratingLabel', { count: n })
      : t(n === 0 ? 'contextMenus.editor.noRating' : 'contextMenus.editor.flagReject');
  const sides = [
    { name: t('mobile.compare.device'), value: Number(change.value), device: true },
    { name: t('immich.settings.title'), value: Number(change.conflict), device: false },
  ];
  async function save() {
    if (local === undefined || busy) return;
    setBusy(true);
    try {
      await resolveRating(change, local);
      setOpen(false);
    } catch {
      setLocal(undefined);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="flex min-h-touch w-full items-center gap-3 py-3 text-start"
        onClick={() => {
          setLocal(undefined);
          setOpen(true);
          setFailed(false);
        }}
      >
        <Star className="shrink-0" size={22} />
        <span className="min-w-0 flex-1">
          {t(account ? 'mobile.connection.different' : 'mobile.connection.resolve')}
          <small className="block text-muted">
            {sides.map((side) => side.name + ' · ' + label(side.value)).join(' / ')}
          </small>
        </span>
        <ChevronRight size={18} />
      </button>
      {open && (
        <MatchScreen
          title={t('mobile.connection.chooseRating')}
          subtitle={change.photo?.originalFileName ?? change.assetId}
          close={() => setOpen(false)}
          footer={
            <>
              <p>{t('mobile.connection.ratingOnly')}</p>
              {failed && (
                <p role="alert" className="text-error">
                  {t('mobile.connection.recheck')}
                </p>
              )}
              <button
                className="primary-button w-full bg-marker text-canvas disabled:opacity-45"
                disabled={local === undefined || busy}
                onClick={() => void save()}
              >
                {t('mobile.connection.useRating')}
              </button>
            </>
          }
        >
          <p className="p-gutter">{t('mobile.connection.ratingHelp')}</p>
          <div className="relative grid aspect-[1.4] min-h-44 grid-cols-2 overflow-hidden bg-panel">
            {change.photo && (
              <div className="absolute inset-x-0 top-1/2 -translate-y-1/2">
                <Thumbnail photo={change.photo} scope={change.scope} />
              </div>
            )}
            {sides.map(({ name, value, device }) => (
              <button
                key={name}
                className="relative flex min-w-0 flex-col items-center justify-end gap-2 border border-transparent bg-linear-to-b from-transparent to-black p-3 text-white first-of-type:border-e-line aria-pressed:border-marker"
                aria-label={name + ' · ' + label(value)}
                aria-pressed={local === device}
                onClick={() => setLocal(device)}
              >
                {name}
                <span className="flex w-full justify-center text-marker">
                  {value > 0
                    ? [1, 2, 3, 4, 5].map((n) => <Star key={n} size={20} fill={n <= value ? 'currentColor' : 'none'} />)
                    : label(value)}
                </span>
              </button>
            ))}
          </div>
          {change.previous !== undefined && (
            <p className="p-gutter text-sm text-muted">
              {t('mobile.connection.lastCommon')} · {label(Number(change.previous))}
            </p>
          )}
        </MatchScreen>
      )}
    </>
  );
}
