import { ModelDownload } from './MobileModels';
import { formatMaskTypeName } from '@rapidraw/utils/maskNames';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { Film, Import } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { withLut, type Adjustments } from '@rapidraw/utils/adjustments';
import { useLutStore, type LutEntry } from '@rapidraw/store/useLutStore';
import { useSettingsStore } from '@rapidraw/store/useSettingsStore';
import type { MobileTool, ToolProps } from './MobileTools';

export function useResources(path: string, adjustments: Adjustments) {
  const [revision, update] = useState(0);
  const [checked, check] = useState<{ adjustments: Adjustments; revision: number; missing: string[] }>();
  useEffect(() => {
    let active = true;
    const finish = (missing: string[]) => {
      if (active) check({ adjustments, revision, missing });
    };
    invoke('mobile_check_resources', { path, adjustments }).then(
      () => finish([]),
      (reason) => finish([String(reason)]),
    );
    return () => {
      active = false;
    };
  }, [path, adjustments, revision]);
  return {
    missing: checked?.adjustments === adjustments && checked.revision === revision ? checked.missing : undefined,
    refresh: () => update((v) => v + 1),
    revision,
  };
}

export function ImportResource({
  lens = false,
  reference,
  refresh,
}: {
  lens?: boolean;
  reference?: string;
  refresh: () => void;
}) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  async function pick() {
    setLoading(true);
    setError(false);
    try {
      const uri = await open({ multiple: false });
      if (!uri) return;
      await invoke('mobile_import_resource', { uri, reference, lens });
      refresh();
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <button
        disabled={loading}
        className="flex min-h-touch shrink-0 items-center gap-2 rounded-control px-3 text-accent disabled:opacity-40"
        onClick={pick}
      >
        <Import size={18} />
        {t('library.importCatalog.import')} {lens ? 'Lensfun XML' : t('ui.lut.label')}
      </button>
      {error && (
        <span role="alert" className="text-sm text-error">
          {t(lens ? 'modals.lensCorrection.lensProfileNotFound' : 'ui.lut.importFailed')}
        </span>
      )}
    </>
  );
}

export function ResourceAlert({
  resources,
  adjustments,
  generate,
}: {
  resources: Pick<ReturnType<typeof useResources>, 'missing' | 'refresh'>;
  adjustments: Adjustments;
  generate?: () => void;
}) {
  const { t } = useTranslation();
  const free = useSettingsStore((s) => s.appSettings?.aiProvider === 'ai-free');
  const missing = resources.missing?.[0];
  if (!missing) return null;
  const lut = missing === adjustments.lutPath;
  const [kind, model, ...name] = missing.split(' · ');
  const mask = !lut && kind === 'Mask';
  const map = !lut && kind === 'EffectMap';
  const effect = {
    lensBlurDepthMap: 'adjustments.effects.lensBlur',
    motionBlurDepthMap: 'adjustments.effects.motionBlur',
    relightNormalMap: 'adjustments.effects.relight',
    fogDepthMap: 'adjustments.effects.fog',
  } as const;
  return (
    <div
      role="alert"
      className="flex max-h-32 flex-wrap items-center justify-between gap-1 overflow-y-auto bg-accent/10 px-4 py-1 text-sm text-action"
    >
      <span className="min-w-32 flex-1 [overflow-wrap:anywhere]">
        {t('video.mediaPool.missing')} ·{' '}
        <bdi>
          {map
            ? t(effect[model as keyof typeof effect])
            : mask
              ? [t('editor.masks.masksTitle'), ...name, formatMaskTypeName(model)].join(' · ')
              : missing}
        </bdi>
      </span>
      {(mask || map) && generate && !free && (
        <button className="min-h-touch px-3 text-accent" onClick={generate}>
          {t('library.aiJobs.retry')}
        </button>
      )}
      {!lut && kind === 'ONNX' ? (
        <ModelDownload key={missing} model={model} refresh={resources.refresh} />
      ) : (
        (lut || kind === 'Lensfun') && (
          <ImportResource key={missing} lens={!lut} reference={lut ? missing : undefined} refresh={resources.refresh} />
        )
      )}
    </div>
  );
}

function LutPanel({ draft, setDraft }: ToolProps) {
  const { t } = useTranslation();
  const luts = useLutStore((s) => s.entries);
  const refresh = useLutStore((s) => s.refresh);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);
  async function select(entry: LutEntry) {
    setBusy(true);
    setFailed(false);
    try {
      const { size } = await invoke<{ size: number }>('load_and_parse_lut', { path: entry.path });
      if (mounted.current) setDraft((a) => withLut(a, { ...entry, size }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {draft.lutName && <p className="truncate px-3 text-center text-sm text-accent">{draft.lutName}</p>}
      {failed && <p role="alert">{t('ui.lut.importFailed')}</p>}
      <div className="tool-row px-2 text-sm">
        <ImportResource refresh={refresh} />
        <button
          disabled={busy || !draft.lutPath}
          className="mode-button disabled:opacity-40"
          onClick={() =>
            setDraft({
              ...draft,
              lutPath: null,
              lutName: null,
              lutSize: 0,
              lutData: null,
              lutIntensity: 100,
              lutIsSceneReferred: false,
            })
          }
        >
          {t('ui.lut.clearLut')}
        </button>
      </div>
      <div className="tool-row px-2 py-1 text-sm">
        {luts.map((entry) => (
          <button
            key={entry.path}
            disabled={busy}
            className="mode-button shrink-0"
            aria-pressed={
              draft.lutPath === entry.path ||
              (entry.isBuiltIn && draft.lutIsSceneReferred && draft.lutName === entry.name)
            }
            onClick={() => select(entry)}
          >
            {entry.name}
          </button>
        ))}
      </div>
    </>
  );
}

export const lutTool: MobileTool = {
  label: 'adjustments.effects.lut',
  Icon: Film,
  Panel: LutPanel,
  parameters: [
    {
      label: 'ui.lut.intensity',
      min: 0,
      max: 100,
      step: 1,
      read: (a) => a.lutIntensity ?? 100,
      write: (a, lutIntensity) => ({ ...a, lutIntensity }),
    },
  ],
};
