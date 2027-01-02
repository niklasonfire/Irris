import { invoke } from '@tauri-apps/api/core';
import { ChevronRight, Circle, CircleCheck, CloudOff, History, LoaderCircle, SlidersHorizontal } from 'lucide-react';
import { MatchScreen } from './MatchInfo';
import { Thumbnail, type Photo } from './ImmichThumbnail';
import { rememberEdit } from './recentEdits';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ResourceAlert } from './MobileResources';
import type { Adjustments } from '@rapidraw/utils/adjustments';
import { Invokes } from '@rapidraw/types/invokes';
import { adjustmentsFromMetadata } from '@rapidraw/utils/developDefaults';

interface Variant {
  device?: string;
  time: string;
  adjustments: unknown;
}
interface Comparison {
  path: string;
  baseAt?: string;
  photo?: Photo;
  token: string;
  local: Variant;
  remote: Variant;
}
interface Props {
  scope: string;
  assetId: string;
  close: () => void;
  resolved: () => void;
  error: (reason: unknown) => string;
}

export function syncError(reason: unknown) {
  switch (reason) {
    case 'forbidden':
    case 'unauthorized':
      return `mobile.connection.${reason}` as const;
    case 'storage':
      return 'mobile.editor.saveFailed';
    case 'independent':
      return 'mobile.compare.independent';
    case 'conflict':
      return 'mobile.sync.conflict';
    case 'offline':
      return 'mobile.disconnected';
    case 'changed':
      return 'mobile.storage.localCopy';
    case 'queued':
      return 'mobile.queue.saved';
  }
}

export default function ImmichConflict({ scope, assetId, close, resolved, error }: Props) {
  const { t, i18n } = useTranslation();
  const [picked, setPicked] = useState<number>();
  const [comparison, setComparison] = useState<
    Comparison & { variants: { url: string; frame: Blob; label: string; source: string; detail: string }[] }
  >();
  const [revision, setRevision] = useState(0);
  const [missing, setMissing] = useState<{ reference: string; adjustments: Adjustments }>();
  const [refresh, setRefresh] = useState(0);
  const [generate, setGenerate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let active = true;
    const urls: string[] = [];
    async function render() {
      const data = await invoke<Comparison>('mobile_immich_compare', { scope, assetId });
      const variants = [];
      for (const variant of [data.local, data.remote]) {
        if (!active) return;
        let jsAdjustments = adjustmentsFromMetadata(variant.adjustments);
        try {
          const prepared = await invoke<Adjustments | null>('mobile_check_resources', {
            path: data.path,
            adjustments: jsAdjustments,
            generate,
          });
          if (prepared) jsAdjustments = prepared;
        } catch (reason) {
          if (active) setMissing({ reference: String(reason), adjustments: jsAdjustments });
          return;
        }
        if (!active) return;
        const buffer = await invoke<ArrayBuffer>(Invokes.GeneratePreviewForPath, {
          path: data.path,
          jsAdjustments,
        });
        if (!active) return;
        const frame = new Blob([buffer], { type: 'image/jpeg' });
        const url = URL.createObjectURL(frame);
        urls.push(url);
        const image = new Image();
        image.src = url;
        await image.decode();
        const source = variant === data.local ? t('mobile.compare.device') : t('immich.section.title');
        const date = new Date(variant.time).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
        const detail = [variant.device, date].filter(Boolean).join(' · ');
        variants.push({ url, frame, source, detail, label: source + ' · ' + detail });
      }
      if (active) setComparison({ ...data, variants });
    }
    void render().catch(() => {
      if (active) setFailure(t('mobile.openFailed'));
    });
    return () => {
      active = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [scope, assetId, revision, refresh, generate, t, i18n.language]);

  async function choose(remote: boolean) {
    if (!comparison || saving) return;
    setSaving(true);
    setFailure('');
    try {
      await invoke('mobile_immich_resolve', {
        scope,
        assetId,
        token: comparison.token,
        remote,
        name: comparison.variants[remote ? 0 : 1].label,
      });
      if (comparison.photo) {
        await rememberEdit(
          comparison.path,
          { scope, sourceId: assetId, photo: comparison.photo },
          comparison.variants[remote ? 1 : 0].frame,
        );
      }
      resolved();
    } catch (reason) {
      if (reason === 'conflict') {
        setComparison(undefined);
        setPicked(undefined);
        setRevision((value) => value + 1);
      } else setFailure(error(reason));
    } finally {
      setSaving(false);
    }
  }
  return (
    <MatchScreen
      title={t('mobile.compare.choose')}
      subtitle={comparison?.photo?.originalFileName ?? comparison?.path.split('/').pop()}
      close={() => {
        if (!saving) close();
      }}
      footer={
        <>
          {failure && (
            <p role="alert" className="text-error">
              {failure}
            </p>
          )}
          <p>{t('mobile.compare.restore')}</p>
          <button
            disabled={picked === undefined || !comparison || saving}
            className="primary-button w-full bg-marker text-base text-canvas disabled:opacity-45"
            onClick={() => void choose(picked === 1)}
          >
            {saving && <LoaderCircle className="animate-spin" />}
            {t(
              picked === undefined
                ? 'mobile.compare.apply'
                : picked === 1
                  ? 'mobile.compare.applyRemote'
                  : 'mobile.compare.applyDevice',
            )}
          </button>
        </>
      }
    >
      <div className="mx-auto flex max-w-xl flex-col gap-3 p-gutter">
        <p className="text-muted">{t(revision ? 'mobile.compare.updated' : 'mobile.compare.question')}</p>
        {missing && (
          <ResourceAlert
            adjustments={missing.adjustments}
            generate={() => {
              setMissing(undefined);
              setGenerate(true);
              setRefresh((value) => value + 1);
            }}
            resources={{
              missing: [missing.reference],
              refresh: () => {
                setMissing(undefined);
                setRefresh((value) => value + 1);
              },
            }}
          />
        )}
        {comparison ? (
          <>
            {comparison.variants.map(({ url, source, detail }, i) => (
              <button
                key={url}
                disabled={saving}
                aria-pressed={picked === i}
                className="relative flex aspect-video min-h-40 landscape:min-h-24 landscape:h-[38dvh] landscape:aspect-auto flex-col justify-end overflow-hidden rounded-control border-2 border-transparent bg-sheet p-3 text-start text-white aria-pressed:border-marker"
                onClick={() => setPicked(i)}
              >
                <img className="absolute inset-0 size-full object-cover" src={url} alt="" />
                <span className="absolute inset-0 bg-linear-to-t from-black/95 via-black/10 to-transparent" />
                <span className="relative flex w-full items-center gap-3">
                  <span className="min-w-0 grow">
                    <strong>{source}</strong>
                    <small className="block text-sm">{detail}</small>
                  </span>
                  {picked === i ? <CircleCheck className="shrink-0 text-marker" /> : <Circle className="shrink-0" />}
                </span>
              </button>
            ))}
            {comparison.baseAt && (
              <p className="flex items-center gap-2 text-sm text-muted">
                <History size={17} className="shrink-0" />
                {t('mobile.compare.base', {
                  date: new Date(comparison.baseAt).toLocaleString(i18n.language, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                })}
              </p>
            )}
          </>
        ) : (
          !failure && !missing && <LoaderCircle className="mx-auto animate-spin text-accent" />
        )}
      </div>
    </MatchScreen>
  );
}

export interface PendingProject {
  assetId: string;
  filename: string;
  conflict: boolean;
  outputs: number;
  revision: string;
}

export function pendingProjects(scope: string, assetId?: string) {
  return invoke<PendingProject[]>('mobile_immich_projects', { scope, assetId });
}

// Both entry points resolve the exact project, even when the displayed cover changes.
export function EditConflicts({
  scope,
  photo,
  children,
}: {
  scope: string;
  photo?: Photo;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<PendingProject[]>([]);
  const [selected, setSelected] = useState<string>();
  const [saved, setSaved] = useState(false);
  const assetId = photo?.id;
  useEffect(() => {
    let generation = 0;
    function load() {
      const current = ++generation;
      void pendingProjects(scope, assetId)
        .then((projects) => {
          if (generation === current) setRows(projects);
        })
        .catch(() => {});
    }
    load();
    window.addEventListener('immich-projects', load);
    return () => {
      generation++;
      window.removeEventListener('immich-projects', load);
    };
  }, [scope, assetId]);

  const projects = photo ? rows.filter((entry) => entry.conflict && entry.assetId === photo.id) : rows;
  if (!projects.length && !children && !saved) return null;
  return (
    <section>
      {!photo && <h3 className="my-3 font-semibold">{t('mobile.connection.openWork')}</h3>}
      {saved && (
        <p role="status" className="py-2 text-sm text-muted">
          {t('mobile.compare.saved')}
        </p>
      )}
      {projects.map(({ assetId, filename, conflict }) =>
        conflict ? (
          <button
            key={assetId}
            className="flex min-h-touch w-full items-center gap-3 py-2 text-start"
            onClick={() => setSelected(assetId)}
          >
            {photo ? (
              <SlidersHorizontal className="shrink-0" size={22} />
            ) : (
              <span className="size-12 shrink-0 overflow-hidden rounded-control">
                <Thumbnail scope={scope} photo={{ id: assetId, originalFileName: filename, version: 'project' }} />
              </span>
            )}
            <span className="min-w-0 grow">
              {t(photo ? 'mobile.compare.info' : 'mobile.compare.account')}
              <small className="block text-sm text-muted [overflow-wrap:anywhere]">
                {photo ? t('mobile.compare.description') : filename + ' · ' + t('mobile.compare.select')}
              </small>
            </span>
            <ChevronRight className="shrink-0" size={18} />
          </button>
        ) : (
          <div key={assetId} className="flex min-h-touch items-center gap-3 py-2">
            <CloudOff className="shrink-0" size={22} />
            <span className="min-w-0">
              {t('mobile.compare.waiting')}
              <small className="block truncate text-muted">{filename}</small>
            </span>
          </div>
        ),
      )}
      {children}
      {selected && (
        <ImmichConflict
          scope={scope}
          assetId={selected}
          close={() => setSelected(undefined)}
          resolved={() => {
            setSelected(undefined);
            setSaved(true);
            setRows((current) => current.filter((entry) => entry.assetId !== selected));
            window.dispatchEvent(new Event('immich-resume'));
          }}
          error={(reason) => t(syncError(reason) ?? 'mobile.editor.saveFailed')}
        />
      )}
    </section>
  );
}
