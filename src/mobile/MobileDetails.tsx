import { mobileError } from './MobileDiagnostics';
import { useState, useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Aperture, Blend, Crosshair, Focus, ScanEye, Waves } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ParseKeys } from 'i18next';
import { useSettingsStore } from '@rapidraw/store/useSettingsStore';
import { useModel, ModelDownload } from './MobileModels';
import { type Adjustments, DenoiseMethod, DetailsAdjustment as Detail } from '@rapidraw/utils/adjustments';
import { activate, enabled, slider, type MobileTool, type ToolProps } from './MobileTools';

function Centre({ stage, zoom, startStroke, draft, setDraft }: ToolProps) {
  const { t } = useTranslation();
  if (!stage || !draft.centré) return null;
  return (
    <button
      aria-label={t('adjustments.details.centre')}
      className="absolute grid size-12 place-items-center rounded-full bg-black/40 text-white"
      style={{
        left: draft.centréX * 100 + '%',
        top: draft.centréY * 100 + '%',
        transform: 'translate(-50%, -50%) scale(' + 1 / zoom + ')',
      }}
      onPointerDown={(event) => {
        event.stopPropagation();
        const rect = stage.getBoundingClientRect();
        startStroke(event, (x, y, phase) => {
          if (phase === 'cancel') return setDraft(draft);
          setDraft(
            activate(
              {
                ...draft,
                centréX: Math.max(0, Math.min(1, (x - rect.left) / rect.width)),
                centréY: Math.max(0, Math.min(1, (y - rect.top) / rect.height)),
              },
              'presence',
            ),
          );
        });
      }}
    >
      <Crosshair />
    </button>
  );
}

const button =
  'min-h-12 rounded-xl bg-white/5 px-3 text-sm aria-pressed:bg-amber-300 aria-pressed:text-black disabled:opacity-40';

function ModelSwitch({
  model,
  label,
  active,
  toggle,
  refreshResources,
}: {
  model: string;
  label: ParseKeys;
  active: boolean;
  toggle: () => void;
  refreshResources: ToolProps['refreshResources'];
}) {
  const { t } = useTranslation();
  const status = useModel(model);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <button className={button} aria-pressed={active} disabled={!active && !status.ready} onClick={toggle}>
        {t(label)}
      </button>
      {status.missing && (
        <>
          <ModelDownload
            model={model}
            refresh={() => {
              status.refresh();
              refreshResources();
            }}
          />
          <span className="w-full text-xs text-amber-100 [overflow-wrap:anywhere]">{status.missing}</span>
        </>
      )}
    </div>
  );
}

const reduction = [
  slider(Detail.LumaNoiseReduction, 'adjustments.details.luminance', 0, 100),
  slider(Detail.ColorNoiseReduction, 'adjustments.details.color', 0, 100),
].map(enabled('noiseReduction'));
const denoise = [
  ...reduction,
  slider(Detail.AiDenoiseAmount, 'adjustments.effects.amount', 0, 100),
  slider(Detail.AiDenoiseDetail, 'adjustments.details.aiDenoiseDetail', 0, 100),
];
const upscale = [slider(Detail.AiUpscaleDetail, 'adjustments.details.aiUpscaleDetail', 0, 100)];

function Noise({ draft, setDraft, setParameters, refreshResources }: ToolProps) {
  const { t } = useTranslation();
  const free = useSettingsStore((s) => s.appSettings?.aiProvider === 'ai-free');
  const current = draft.aiDenoiseEnabled && draft.activeTools.noiseReduction !== false && draft.aiDenoiseMethod;
  function toggle(method: DenoiseMethod) {
    const on = current !== method;
    setDraft(activate({ ...draft, aiDenoiseEnabled: on, aiDenoiseMethod: method }, 'noiseReduction'));
    setParameters(on ? denoise : reduction);
  }
  return (
    <div className="flex flex-wrap gap-2 p-2">
      <button
        className={button}
        aria-pressed={current === DenoiseMethod.Bm3d}
        onClick={() => toggle(DenoiseMethod.Bm3d)}
      >
        {t('adjustments.details.classicDenoise')}
      </button>
      {!free && (
        <ModelSwitch
          model="denoise"
          label="adjustments.details.aiDenoise"
          active={current === DenoiseMethod.Ai}
          toggle={() => toggle(DenoiseMethod.Ai)}
          refreshResources={refreshResources}
        />
      )}
    </div>
  );
}

function Enhance({ draft, setDraft, setParameters, refreshResources }: ToolProps) {
  const shake = draft.shakeReductionEnabled && draft.activeTools.shakeReduction !== false;
  const scale = draft.aiUpscaleEnabled && draft.activeTools.superResolution !== false;
  return (
    <div className="flex flex-wrap gap-2 p-2">
      <ModelSwitch
        model="shake"
        label="adjustments.details.shakeReduction"
        active={shake}
        refreshResources={refreshResources}
        toggle={() => setDraft(activate({ ...draft, shakeReductionEnabled: !shake }, 'shakeReduction'))}
      />
      <ModelSwitch
        model="upscale"
        label="adjustments.details.aiUpscale"
        active={scale}
        refreshResources={refreshResources}
        toggle={() => {
          setDraft(activate({ ...draft, aiUpscaleEnabled: !scale }, 'superResolution'));
          setParameters(scale ? [] : upscale);
        }}
      />
    </div>
  );
}

export const detailTools: MobileTool[] = [
  {
    label: 'adjustments.details.sharpening',
    Icon: Focus,
    parameters: [
      slider(Detail.Sharpness, 'adjustments.details.sharpness', -100, 100),
      slider(Detail.SharpnessThreshold, 'adjustments.details.threshold', 0, 80),
    ].map(enabled('sharpening')),
  },
  {
    label: 'adjustments.details.presence',
    Icon: Aperture,
    parameters: [
      slider(Detail.Clarity, 'adjustments.details.clarity', -100, 100),
      slider(Detail.Structure, 'adjustments.details.structure', -100, 100),
      slider(Detail.Dehaze, 'adjustments.details.dehaze', -100, 100),
      slider(Detail.Centré, 'adjustments.details.centre', -100, 100),
    ].map(enabled('presence')),
    Overlay: Centre,
  },
  {
    label: 'adjustments.details.noiseReduction',
    Icon: Waves,
    parameters: (_, base) => (base.aiDenoiseEnabled && base.activeTools.noiseReduction !== false ? denoise : reduction),
    Panel: Noise,
  },
  {
    label: 'adjustments.details.enhance',
    Icon: ScanEye,
    requiresAi: true,
    parameters: (_, base) => (base.aiUpscaleEnabled && base.activeTools.superResolution !== false ? upscale : []),
    Panel: Enhance,
  },
  {
    label: 'adjustments.details.chromaticAberration',
    Icon: Blend,
    parameters: [
      slider(Detail.ChromaticAberrationRedCyan, 'adjustments.details.redCyan', -100, 100),
      slider(Detail.ChromaticAberrationBlueYellow, 'adjustments.details.blueYellow', -100, 100),
    ].map(enabled('chromaticAberration')),
  },
];

const jobs = [
  ['ai-shake-reduction', 'shakeReduction', Detail.ShakeReductionEnabled, 'editor.ai.reducingShake'],
  ['ai-denoise', 'noiseReduction', Detail.AiDenoiseEnabled, 'editor.ai.denoising'],
  ['ai-upscale', 'superResolution', Detail.AiUpscaleEnabled, 'editor.ai.upscaling'],
] as const;

export function useDetailPreview(path: string, draft: Adjustments) {
  const { t } = useTranslation();
  const [revision, update] = useState(0);
  const [statuses, setStatuses] = useState<Record<string, number | string | undefined>>({});
  useEffect(() => {
    const listeners = jobs.flatMap(([event]) => {
      const set = (status?: number | string) => setStatuses((s) => ({ ...s, [event]: status }));
      return [
        listen<{ path: string; progress: number }>(event + '-progress', ({ payload }) => {
          if (payload.path === path) set(payload.progress);
        }),
        listen<string>(event + '-ready', ({ payload }) => {
          if (payload !== path) return;
          set();
          update((n) => n + 1);
        }),
        listen<{ path: string; error: string }>(event + '-error', ({ payload }) => {
          if (payload.path === path) set(mobileError(payload.error));
        }),
      ];
    });
    return () => {
      for (const listener of listeners) void listener.then((stop) => stop());
    };
  }, [path]);
  const active = jobs.find(
    ([event, id, key]) => draft[key] && draft.activeTools[id] !== false && statuses[event] !== undefined,
  );
  const status = active && statuses[active[0]];
  return {
    revision,
    message: active && (typeof status === 'number' ? t(active[3]) + ' ' + Math.round(status * 100) + '%' : status),
    failed: typeof status === 'string',
  };
}
