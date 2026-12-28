import { mobileError } from './MobileDiagnostics';
import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { Camera, FileUp, LoaderCircle, Palette, Sparkles, Sun, Thermometer, WandSparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import PreviewThumbnail, { renderPreviewUrl } from '@rapidraw/components/ui/PreviewThumbnail';
import { usePresets } from '@rapidraw/hooks/usePresets';
import type { Preset } from '@rapidraw/types/editor';
import { Invokes } from '@rapidraw/types/invokes';
import {
  applyPresetAdjustments,
  AutoAdjustMode,
  BasicAdjustment,
  ColorAdjustment,
  mergeActiveTools,
  mixAdjustments,
  presetPatch,
  type Adjustments,
} from '@rapidraw/utils/adjustments';
import { getDefaultAdjustmentsFor } from '@rapidraw/utils/developDefaults';
import {
  MAX_TEMPERATURE,
  MAX_TINT,
  MIN_TEMPERATURE,
  RELATIVE_RANGE,
  getRelativeWhiteBalance,
  kelvinSliderScale,
  resolveWhiteBalance,
  withKelvinWhiteBalance,
  withRelativeWhiteBalance,
} from '@rapidraw/utils/whiteBalance';
import {
  activate,
  enabled,
  slider,
  type MobileImage,
  type MobileTool,
  type Parameter,
  type ToolProps,
} from './MobileTools';

function Looks({ path, base, setDraft, setParameters }: ToolProps) {
  const { t } = useTranslation();
  const { presets, isLoading, importPresetsFromFiles } = usePresets(base);
  const items = useMemo(
    () => presets.flatMap<Preset>((item) => (item.preset ? [item.preset] : (item.folder?.children ?? []))),
    [presets],
  );
  const strip = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string>();
  const [previews, setPreviews] = useState<Record<string, string | null>>({});
  const [defaults, setDefaults] = useState<Adjustments>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void getDefaultAdjustmentsFor(path).then(
      (value) => {
        if (active) setDefaults(value);
      },
      (reason) => {
        if (active) setError(mobileError(reason));
      },
    );
    return () => {
      active = false;
    };
  }, [path]);
  useEffect(() => {
    let active = true;
    const urls: string[] = [];
    let queue = Promise.resolve();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          const item = items[Number(entry.target.getAttribute('data-index'))];
          queue = queue.then(async () => {
            if (!active) return;
            const url = await renderPreviewUrl(applyPresetAdjustments(base, item)).catch(() => null);
            if (!active) {
              if (url) URL.revokeObjectURL(url);
              return;
            }
            if (url) urls.push(url);
            setPreviews((prev) => ({ ...prev, [item.id]: url }));
          });
        }
      },
      { root: strip.current },
    );
    strip.current?.querySelectorAll('[data-index]').forEach((button) => observer.observe(button));
    return () => {
      active = false;
      observer.disconnect();
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [items, base]);

  function select(item: Preset) {
    if (!defaults) return;
    if (item.id === selected) {
      setSelected(undefined);
      setParameters([]);
      setDraft(base);
      return;
    }
    const patch = presetPatch(item);
    const initial = defaults;
    function amount(value: number): Parameter {
      return {
        label: 'editor.presets.amount',
        min: 0,
        max: 200,
        step: 1,
        read: () => value,
        write: (_, next) => {
          setParameters([amount(next)]);
          return { ...base, ...mixAdjustments(patch, next, initial) };
        },
      };
    }
    setSelected(item.id);
    setParameters([amount(100)]);
    setDraft({ ...base, ...patch });
  }

  async function importLooks() {
    setError('');
    try {
      const paths = await open({ multiple: true, title: t('editor.presets.dialog.importPresetsTitle') });
      if (!paths?.length) return;
      const { failures } = await importPresetsFromFiles(paths);
      setPreviews({});
      setError(
        failures
          .map((failure) =>
            t('editor.presets.toasts.importFailed', { fileName: failure.fileName, error: mobileError(failure.error) }),
          )
          .join(' '),
      );
    } catch (reason) {
      setError(mobileError(reason));
    }
  }
  return (
    <>
      <div className="flex items-center gap-1 px-2">
        <button
          className="grid size-12 shrink-0 place-items-center rounded-full bg-white/10 text-amber-200 disabled:opacity-40"
          aria-label={t('editor.presets.tooltips.import')}
          disabled={isLoading}
          onClick={importLooks}
        >
          <FileUp size={21} />
        </button>
        <div ref={strip} className="flex min-h-16 flex-1 items-center gap-2 overflow-x-auto px-1 py-2 text-sm">
          {!items.length && (
            <span className="mx-auto text-zinc-400">
              {t(isLoading ? 'editor.presets.status.loading' : 'editor.presets.status.empty')}
            </span>
          )}
          {items.map((preset, i) => (
            <button
              key={preset.id}
              data-index={i}
              aria-pressed={selected === preset.id}
              disabled={!defaults}
              className="w-22 shrink-0 rounded-xl p-1 aria-pressed:bg-amber-300 aria-pressed:text-zinc-950 disabled:opacity-50"
              onClick={() => select(preset)}
            >
              <PreviewThumbnail alt="" url={previews[preset.id]} />
              <span className="mt-1 block truncate text-xs">{preset.name}</span>
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p role="alert" className="px-3 py-1 text-sm text-red-200">
          {error}
        </p>
      )}
    </>
  );
}

export const looks: MobileTool = { label: 'mobile.studio.looks', Icon: Sparkles, Panel: Looks };

export const chip =
  'flex min-h-12 shrink-0 items-center justify-center gap-2 rounded-xl bg-white/5 px-4 text-sm aria-pressed:bg-amber-300 aria-pressed:text-zinc-950';
export const row = 'flex items-center gap-2 overflow-x-auto px-3 py-2';

function ToneMapper({ image, draft, setDraft }: ToolProps) {
  const { t } = useTranslation();
  return (
    <div className={row} role="group" aria-label={t('adjustments.basic.toneMapper')}>
      {(['basic', 'agx'] as const).map((toneMapper) => (
        <button
          key={toneMapper}
          className={chip}
          aria-pressed={draft.toneMapper === toneMapper}
          onClick={() => setDraft(activate({ ...draft, toneMapper }, 'basic'))}
        >
          {t(`adjustments.basic.mappers.${toneMapper}`)}
        </button>
      ))}
      {image.has_camera_match && (
        <button
          className={chip}
          aria-pressed={draft.cameraMatch}
          onClick={() => setDraft(activate({ ...draft, cameraMatch: !draft.cameraMatch }, 'basic'))}
        >
          <Camera size={17} />
          {t('adjustments.basic.cameraMatch')}
        </button>
      )}
      {image.is_raw && (
        <button
          className={chip}
          aria-pressed={draft.baselineExposure}
          onClick={() => setDraft(activate({ ...draft, baselineExposure: !draft.baselineExposure }, 'basic'))}
        >
          {t('settings.processing.preprocessing.baselineExposure')}
        </button>
      )}
    </div>
  );
}

function Auto({ base, setDraft }: ToolProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<AutoAdjustMode>(AutoAdjustMode.Normal);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    async function apply() {
      try {
        const patch = await invoke<Partial<Adjustments>>(Invokes.CalculateAutoAdjustments, {
          jsAdjustments: base,
          mode,
        });
        if (active) setDraft({ ...base, ...patch, activeTools: mergeActiveTools(base, patch) });
      } catch (err) {
        if (active) setError(t('contextMenus.toasts.failedApplyAuto', { err: mobileError(err) }));
      } finally {
        if (active) setBusy(false);
      }
    }
    void apply();
    return () => {
      active = false;
    };
  }, [mode, base, setDraft, t]);
  return (
    <>
      <div className={row}>
        {Object.values(AutoAdjustMode).map((item) => (
          <button
            key={item}
            className={chip}
            aria-pressed={mode === item}
            disabled={busy || mode === item}
            onClick={() => {
              setBusy(true);
              setError('');
              setDraft(base);
              setMode(item);
            }}
          >
            {t(`contextMenus.autoAdjustModes.${item}`)}
            {mode === item && busy && <LoaderCircle size={16} className="animate-spin" />}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="px-3 py-1 text-sm text-red-200">
          {error}
        </p>
      )}
    </>
  );
}

function balanceParameters({ as_shot_white_balance: asShot }: MobileImage, kelvin: boolean): Parameter[] {
  const read = kelvin ? resolveWhiteBalance : getRelativeWhiteBalance;
  const write = kelvin ? withKelvinWhiteBalance : withRelativeWhiteBalance;
  const tint = kelvin ? MAX_TINT : RELATIVE_RANGE;
  const parameters: Parameter[] = [
    {
      label: 'adjustments.color.temperature',
      min: kelvin ? MIN_TEMPERATURE : -RELATIVE_RANGE,
      max: kelvin ? MAX_TEMPERATURE : RELATIVE_RANGE,
      step: kelvin ? 50 : 1,
      scale: kelvin ? kelvinSliderScale : undefined,
      read: (a) => read(asShot, a).temperature,
      write: (a, temperature) => write(a, { ...read(asShot, a), temperature }),
    },
    {
      label: 'adjustments.color.tint',
      min: -tint,
      max: tint,
      step: 1,
      read: (a) => read(asShot, a).tint,
      write: (a, tint) => write(a, { ...read(asShot, a), tint }),
    },
  ];
  return parameters.map(enabled('whiteBalance'));
}

function Balance({ image, base, draft, setParameters, setDraft }: ToolProps) {
  const { t } = useTranslation();
  const [kelvin, setKelvin] = useState(!!base.whiteBalance);
  const wb = resolveWhiteBalance(image.as_shot_white_balance, draft);
  return (
    <div className={row}>
      <button
        className={chip}
        aria-pressed={kelvin}
        aria-label={t('adjustments.color.kelvinModeTooltip')}
        onClick={() => {
          setParameters(balanceParameters(image, !kelvin));
          setKelvin(!kelvin);
        }}
      >
        <Thermometer size={18} />
        {Math.round(wb.temperature)} K
      </button>
      <button
        className={chip}
        onClick={() => setDraft(activate(withRelativeWhiteBalance(draft, { temperature: 0, tint: 0 }), 'whiteBalance'))}
      >
        {t('adjustments.basic.reset')}
      </button>
    </div>
  );
}

export const lightTools: MobileTool[] = [
  {
    label: 'adjustments.basic.exposure',
    Icon: Sun,
    Panel: ToneMapper,
    parameters: [
      slider(BasicAdjustment.Exposure, 'adjustments.basic.exposure', -5, 5, 0.01),
      slider(BasicAdjustment.Contrast, 'adjustments.basic.contrast', -100, 100),
      slider(BasicAdjustment.Highlights, 'adjustments.basic.highlights', -100, 100),
      slider(BasicAdjustment.Shadows, 'adjustments.basic.shadows', -100, 100),
      slider(BasicAdjustment.Whites, 'adjustments.basic.whites', -100, 100),
      slider(BasicAdjustment.Blacks, 'adjustments.basic.blacks', -100, 100),
      slider(BasicAdjustment.Brightness, 'adjustments.basic.brightness', -5, 5, 0.01),
    ].map(enabled('basic')),
  },
  {
    label: 'adjustments.color.whiteBalance',
    Icon: Thermometer,
    Panel: Balance,
    parameters: (image, base) => balanceParameters(image, !!base.whiteBalance),
  },
  {
    label: 'adjustments.color.vibrance',
    Icon: Palette,
    parameters: [
      slider(ColorAdjustment.Vibrance, 'adjustments.color.vibrance', -100, 100),
      slider(ColorAdjustment.Saturation, 'adjustments.color.saturation', -100, 100),
    ].map(enabled('colorPresence')),
  },
  { label: 'contextMenus.editor.autoAdjust', Icon: WandSparkles, Panel: Auto },
];
