import { mobileError } from './MobileDiagnostics';
import { invoke } from '@tauri-apps/api/core';
import {
  Aperture,
  Blend,
  CloudFog,
  CopyPlus,
  Crosshair,
  Grid2X2,
  Lamp,
  Plus,
  Sparkles,
  SprayCan,
  Trash2,
  Wind,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { DepthRangePicker } from '@rapidraw/components/adjustments/DepthRangePicker';
import { useSettingsStore } from '@rapidraw/store/useSettingsStore';
import {
  CreativeAdjustment,
  Effect,
  createRelightLight,
  getActiveTools,
  setToolActive,
  type Adjustments,
  type Coord,
  type MaskContainer,
  type RelightLight,
} from '@rapidraw/utils/adjustments';
import { geometryAnchor } from '@rapidraw/utils/maskUtils';
import { ModelDownload, useModel } from './MobileModels';
import { activate, enabled, slider, type MobileTool, type Parameter, type ToolProps } from './MobileTools';
import { useImageCoordinates } from './useImageCoordinates';

const row = 'flex items-center gap-2 overflow-x-auto px-3 py-1 text-sm';
const button =
  'min-h-11 shrink-0 rounded-xl bg-white/10 px-3 aria-pressed:bg-amber-300 aria-pressed:text-black disabled:opacity-40';
const amount = 'adjustments.effects.amount';
const spatial = {
  lensBlur: { key: Effect.LensBlurDepthMap, flag: Effect.LensBlurEnabled, label: 'adjustments.effects.lensBlur' },
  fog: { key: Effect.FogDepthMap, flag: Effect.FogEnabled, label: 'adjustments.effects.fog' },
  relight: { key: Effect.RelightNormalMap, flag: Effect.RelightEnabled, label: 'adjustments.effects.relight' },
  motionBlur: {
    key: 'motionBlurDepthMap',
    flag: Effect.MotionBlurDepthEnabled,
    label: 'adjustments.effects.motionBlurDepth',
  },
} as const;
type Spatial = keyof typeof spatial;

function patchMotion(
  draft: Adjustments,
  mask: MaskContainer,
  patch: Partial<Pick<Adjustments, 'motionBlurType' | 'motionBlurLayer' | 'motionBlurDepthEnabled'>>,
) {
  return {
    ...draft,
    masks: draft.masks.map((m) =>
      m !== mask
        ? m
        : {
            ...m,
            adjustments: {
              ...m.adjustments,
              ...patch,
              activeTools: setToolActive(m.adjustments.activeTools, 'motionBlur', true),
            },
          },
    ),
  };
}

function MapToggle({ props, id, mask }: { props: ToolProps; id: Spatial; mask?: MaskContainer }) {
  const { t } = useTranslation();
  const { draft, setDraft, path, setPending, refreshResources } = props;
  const { key, flag, label } = spatial[id];
  const model = id === 'relight' ? 'normal' : 'ai-depth';
  const status = useModel(model);
  const value = draft[key];
  const active = mask
    ? mask.adjustments.motionBlurDepthEnabled && mask.adjustments.activeTools?.motionBlur !== false
    : draft[flag] && getActiveTools(draft)[id] !== false;
  const [cached, setCached] = useState<string | null>();
  const [error, setError] = useState<string>();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    invoke<string | null>('mobile_effect_map', { path, key, value }).then(
      (map) => {
        if (live) setCached(map);
      },
      (e) => {
        if (live) setError(mobileError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [key, path, value]);
  function update(on: boolean, map?: string) {
    let next = map ? { ...draft, [key]: map } : draft;
    if (mask) {
      next = patchMotion(next, mask, { motionBlurDepthEnabled: on });
    } else {
      next = activate({ ...next, [flag]: on }, id);
      if (id === 'relight' && on && !active && !next.relightLights.length)
        next.relightLights = [createRelightLight(0.5, 0.5)];
    }
    setDraft(next);
  }
  async function enable() {
    if (cached) {
      update(true, cached);
      return;
    }
    setError(undefined);
    setPending(true);
    try {
      const map = await invoke<string>(
        id === 'relight' ? 'generate_relight_normal_map' : 'generate_full_image_depth_map',
        { jsAdjustments: draft },
      );
      if (mounted.current) {
        setCached(map);
        update(true, map);
        refreshResources();
      }
    } catch (e) {
      if (mounted.current) setError(mobileError(e));
    } finally {
      if (mounted.current) setPending(false);
    }
  }
  const missing = cached === null || (!!cached && cached !== value);
  const blocked = !cached && (cached === undefined || !status.ready);
  return (
    <div className={row}>
      <button
        className={button}
        aria-pressed={active}
        disabled={!active && blocked}
        onClick={() => (active ? update(false) : enable())}
      >
        {t(label)}
      </button>
      {active && missing && (
        <button className={button} disabled={blocked} onClick={enable}>
          {t('library.aiJobs.retry')}
        </button>
      )}
      {cached === null && status.missing && (
        <>
          <span className="shrink-0 text-amber-200">{status.missing}</span>
          <ModelDownload
            model={model}
            refresh={() => {
              status.refresh();
              refreshResources();
            }}
          />
        </>
      )}
      {error && (
        <span role="alert" className="text-red-200">
          {error}
        </span>
      )}
    </div>
  );
}

function Marker({
  props,
  point,
  move,
  label,
}: {
  props: ToolProps;
  point: Coord;
  move: (p: Coord) => void;
  label: string;
}) {
  const { stage, zoom, startStroke, setDraft, draft } = props;
  if (!stage) return null;
  return createPortal(
    <button
      aria-label={label}
      className="absolute grid size-12 place-items-center text-amber-200 drop-shadow-md"
      style={{
        left: point.x * 100 + '%',
        top: point.y * 100 + '%',
        transform: 'translate(-50%, -50%) scale(' + 1 / zoom + ')',
      }}
      onPointerDown={(event) => {
        event.stopPropagation();
        const bounds = stage.getBoundingClientRect();
        const clamp = (n: number) => Math.max(0, Math.min(1, n));
        startStroke(event, (x, y, phase) =>
          phase === 'cancel'
            ? setDraft(draft)
            : move({ x: clamp((x - bounds.left) / bounds.width), y: clamp((y - bounds.top) / bounds.height) }),
        );
      }}
    >
      <Crosshair />
    </button>,
    stage,
  );
}

function Vignette(props: ToolProps) {
  const { t } = useTranslation();
  const { draft, setDraft } = props;
  const move = ({ x, y }: Coord) =>
    setDraft(activate({ ...draft, vignetteCenterX: x, vignetteCenterY: y }, 'vignette'));
  return (
    <div className={row}>
      <Marker
        props={props}
        label={t('adjustments.effects.relightPosition')}
        point={{ x: draft.vignetteCenterX, y: draft.vignetteCenterY }}
        move={move}
      />
      <button className={button} onClick={() => move({ x: 0.5, y: 0.5 })}>
        {t('adjustments.effects.relightPosition')} · {t('adjustments.basic.reset')}
      </button>
    </div>
  );
}

function Motion({ props, mask }: { props: ToolProps; mask?: MaskContainer }) {
  const { t } = useTranslation();
  const { draft, setDraft, setParameters } = props;
  const free = useSettingsStore((s) => s.appSettings?.aiProvider === 'ai-free');
  const values = mask?.adjustments ?? draft;
  const { motionBlurType: type, motionBlurDepthEnabled: depth } = values;
  useLayoutEffect(() => {
    if (mask) return;
    const parameters = [slider(Effect.MotionBlurAmount, amount, 0, 100)];
    if (type === 'linear')
      parameters.push(slider(Effect.MotionBlurAngle, 'adjustments.effects.motionBlurAngle', -90, 90));
    parameters.push(slider(Effect.MotionBlurHighlights, 'adjustments.effects.motionBlurHighlights', 0, 100));
    if (!free && type !== 'spin' && depth)
      parameters.push(slider(Effect.MotionBlurDepth, 'adjustments.effects.motionBlurDepth', 0, 100));
    setParameters(parameters.map(enabled('motionBlur')));
  }, [type, depth, mask, free, setParameters]);
  function edit(patch: Partial<Pick<Adjustments, 'motionBlurType' | 'motionBlurLayer'>>) {
    setDraft(mask ? patchMotion(draft, mask, patch) : activate({ ...draft, ...patch }, 'motionBlur'));
  }
  return (
    <>
      <div className={row}>
        {(['linear', 'zoom', 'spin', 'smooth'] as const).map(
          (mode) =>
            (mask || mode !== 'smooth') && (
              <button
                key={mode}
                className={button}
                aria-pressed={type === mode}
                onClick={() => edit({ motionBlurType: mode })}
              >
                {t(`adjustments.effects.motionBlurTypes.${mode}`)}
              </button>
            ),
        )}
      </div>
      {mask && type !== 'spin' && type !== 'smooth' && (
        <div className={row}>
          {(['auto', 'subject', 'panning', 'uniform'] as const).map((layer) => (
            <button
              key={layer}
              className={button}
              aria-pressed={values.motionBlurLayer === layer}
              onClick={() => edit({ motionBlurLayer: layer })}
            >
              {t(`adjustments.effects.motionBlurLayers.${layer}`)}
            </button>
          ))}
        </div>
      )}
      {!free && type !== 'spin' && <MapToggle id="motionBlur" props={props} mask={mask} />}
    </>
  );
}
export { Motion as MaskMotion };

export const effectTools: MobileTool[] = [
  {
    label: 'adjustments.effects.grain',
    Icon: SprayCan,
    parameters: [
      slider(Effect.GrainAmount, amount, 0, 100),
      slider(Effect.GrainSize, 'adjustments.effects.size', 0, 100),
      slider(Effect.GrainRoughness, 'adjustments.effects.roughness', 0, 100),
    ].map(enabled('grain')),
  },
  {
    label: 'adjustments.effects.vignette',
    Icon: Blend,
    Panel: Vignette,
    parameters: [
      slider(Effect.VignetteAmount, amount, -100, 100),
      slider(Effect.VignetteMidpoint, 'adjustments.effects.midpoint', 0, 100),
      slider(Effect.VignetteRoundness, 'adjustments.effects.roundness', -100, 100),
      slider(Effect.VignetteFeather, 'adjustments.effects.feather', 0, 100),
    ].map(enabled('vignette')),
  },
  {
    label: 'adjustments.effects.creative',
    Icon: Sparkles,
    parameters: [
      slider(CreativeAdjustment.GlowAmount, 'adjustments.effects.glow', 0, 100),
      slider(CreativeAdjustment.HalationAmount, 'adjustments.effects.halation', 0, 100),
      slider(CreativeAdjustment.FlareAmount, 'adjustments.effects.lightFlares', 0, 100),
    ].map(enabled('creative')),
  },
  {
    label: 'adjustments.effects.pixelate',
    Icon: Grid2X2,
    parameters: [enabled('pixelate')(slider(Effect.PixelateAmount, amount, 0, 100))],
  },
  { label: 'adjustments.effects.motionBlur', Icon: Wind, Panel: (props) => <Motion props={props} /> },
  {
    requiresAi: true,
    label: spatial.lensBlur.label,
    Icon: Aperture,
    Panel: (props) => <SpatialPanel props={props} id="lensBlur" />,
  },
  {
    requiresAi: true,
    label: spatial.fog.label,
    Icon: CloudFog,
    Panel: (props) => <SpatialPanel props={props} id="fog" />,
  },
  {
    requiresAi: true,
    label: spatial.relight.label,
    Icon: Lamp,
    Panel: (props) => <SpatialPanel props={props} id="relight" />,
  },
];

const bokeh = {
  circle: 'adjustments.effects.bokehCircular',
  hexagon: 'adjustments.effects.bokehHexagonal',
  octagon: 'adjustments.effects.bokehOctagonal',
  ring: 'adjustments.effects.bokehRing',
} as const;

function Lens({ draft, setDraft, setDragging }: ToolProps) {
  const { t } = useTranslation();
  return (
    <>
      <div className={row}>
        {Object.entries(bokeh).map(([shape, label]) => (
          <button
            className={button}
            key={shape}
            aria-pressed={draft.lensBlurShape === shape}
            onClick={() => setDraft({ ...draft, lensBlurShape: shape as Adjustments['lensBlurShape'] })}
          >
            {t(label)}
          </button>
        ))}
      </div>
      <div className="px-5 py-2">
        <DepthRangePicker
          minDepth={100 - draft.lensBlurMaxDepth}
          maxDepth={100 - draft.lensBlurMinDepth}
          minFade={draft.lensBlurMaxFade}
          maxFade={draft.lensBlurMinFade}
          defaultMinDepth={10}
          defaultMaxDepth={90}
          defaultMinFade={10}
          defaultMaxFade={10}
          onDragStateChange={setDragging}
          onChange={(v) =>
            setDraft((a) => ({
              ...a,
              lensBlurMinDepth: 100 - v.maxDepth,
              lensBlurMaxDepth: 100 - v.minDepth,
              lensBlurMinFade: v.maxFade,
              lensBlurMaxFade: v.minFade,
            }))
          }
        />
      </div>
    </>
  );
}

function lightParameters(id: string | undefined, type: RelightLight['type'] | undefined, shadows: boolean) {
  const parameters: Parameter[] = [];
  function field(
    key: Exclude<keyof RelightLight, 'id' | 'anchor' | 'color' | 'type'>,
    label: Parameter['label'],
    min = 0,
    max = 100,
  ) {
    parameters.push({
      label,
      min,
      max,
      step: 1,
      read: (a) => a.relightLights.find((l) => l.id === id)?.[key] ?? 0,
      write: (a, value) => ({
        ...a,
        relightLights: a.relightLights.map((l) => (l.id === id ? { ...l, [key]: value } : l)),
      }),
    });
  }
  if (id) {
    field('intensity', 'adjustments.effects.relightIntensity');
    if (type !== 'directional') {
      field('depth', 'adjustments.effects.relightDepth');
      field('radius', 'adjustments.effects.relightFalloff');
    }
    if (type !== 'point') {
      field('angle', 'adjustments.effects.relightAngle', 0, 360);
      field('elevation', 'adjustments.effects.relightElevation', -180, 180);
    }
    if (type === 'spot') {
      field('cone', 'adjustments.effects.relightCone');
      field('feather', 'adjustments.effects.feather');
    }
    field('temperature', 'adjustments.color.temperature', -100);
    field('tint', 'adjustments.color.tint', -100);
  }
  parameters.push(
    slider(Effect.RelightAmbient, 'adjustments.effects.relightAmbient', -100, 100),
    slider(Effect.RelightSoftness, 'adjustments.effects.relightSoftness', 0, 100),
    slider(Effect.RelightShine, 'adjustments.effects.relightShine', 0, 100),
  );
  if (shadows)
    parameters.push(slider(Effect.RelightShadowSoftness, 'adjustments.effects.relightShadowSoftness', 0, 100));
  return parameters;
}

function Lights(props: ToolProps) {
  const { t } = useTranslation();
  const { draft, setDraft, setParameters, image } = props;
  const coords = useImageCoordinates(image, draft);
  const lights = draft.relightLights;
  const [selected, select] = useState<string>();
  const light = lights.find((l) => l.id === selected) ?? lights[0];
  const { id, type } = light ?? {};
  useLayoutEffect(
    () => setParameters(lightParameters(id, type, draft.relightShadows)),
    [id, type, draft.relightShadows, setParameters],
  );
  function edit(patch: Partial<RelightLight>) {
    setDraft({ ...draft, relightLights: lights.map((l) => (l === light ? { ...l, ...patch } : l)) });
  }
  const center = coords && !('error' in coords) ? coords.toImage({ x: 0.5, y: 0.5 }, true) : { x: 0.5, y: 0.5 };
  function add(source?: RelightLight) {
    const next = createRelightLight(center.x, center.y);
    setDraft({ ...draft, relightLights: [...lights, source ? { ...source, id: next.id } : next] });
    select(next.id);
  }
  return (
    <>
      <div className={row}>
        <button className={button} aria-label={t('adjustments.effects.relightAddLight')} onClick={() => add()}>
          <Plus size={18} />
        </button>
        {lights.map((l, i) => (
          <button className={button} key={l.id} aria-pressed={l === light} onClick={() => select(l.id)}>
            {t('adjustments.effects.relightLight', { index: i + 1 })}
          </button>
        ))}
        {light && (
          <>
            <button
              className={button}
              aria-label={t('adjustments.effects.relightDuplicateLight')}
              onClick={() => add(light)}
            >
              <CopyPlus size={18} />
            </button>
            <button
              className={button}
              aria-label={t('adjustments.effects.relightRemoveLight')}
              onClick={() => setDraft({ ...draft, relightLights: lights.filter((l) => l !== light) })}
            >
              <Trash2 size={18} />
            </button>
          </>
        )}
      </div>
      <div className={row}>
        {light && (
          <>
            {type !== 'directional' && (
              <button
                className={button}
                aria-label={t('adjustments.effects.relightPosition') + ' · ' + t('adjustments.basic.reset')}
                onClick={() => edit({ ...center, anchor: geometryAnchor(draft) })}
              >
                <Crosshair size={18} />
              </button>
            )}
            <input
              type="color"
              className="size-11 shrink-0"
              aria-label={t('adjustments.effects.relightColor')}
              value={light.color}
              onChange={(e) => edit({ color: e.target.value })}
            />
            {(['point', 'spot', 'directional'] as const).map((mode) => (
              <button key={mode} className={button} aria-pressed={type === mode} onClick={() => edit({ type: mode })}>
                {t(`adjustments.effects.relightTypes.${mode}`)}
              </button>
            ))}
            {coords &&
              ('error' in coords ? (
                <span role="alert">{coords.error}</span>
              ) : (
                type !== 'directional' && (
                  <Marker
                    props={props}
                    label={t('adjustments.effects.relightPosition')}
                    point={coords.toView(light, true)}
                    move={(p) => edit({ ...coords.toImage(p, true), anchor: geometryAnchor(draft) })}
                  />
                )
              ))}
          </>
        )}
        <button
          className={button}
          aria-pressed={draft.relightShadows}
          onClick={() => setDraft({ ...draft, relightShadows: !draft.relightShadows })}
        >
          {t('adjustments.effects.relightShadows')}
        </button>
      </div>
    </>
  );
}

const depthParameters = {
  lensBlur: [
    slider(Effect.LensBlurAmount, amount, 0, 100),
    slider(Effect.lensBlurDiffusion, 'adjustments.effects.lensDiffusion', 0, 100),
  ],
  fog: [
    slider(Effect.FogAmount, amount, 0, 100),
    slider(Effect.FogStart, 'adjustments.effects.fogStart', 0, 100),
    slider(Effect.FogDensity, 'adjustments.effects.fogDensity', 0, 100),
    slider(Effect.FogHeight, 'adjustments.effects.fogHeight', 0, 100),
    slider(Effect.FogVariation, 'adjustments.effects.fogVariation', 0, 100),
    slider(Effect.FogGlow, 'adjustments.effects.glow', 0, 100),
    slider(Effect.FogTemperature, 'adjustments.color.temperature', -100, 100),
    slider(Effect.FogTint, 'adjustments.color.tint', -100, 100),
  ],
};

function SpatialPanel({ id, props }: { id: Exclude<Spatial, 'motionBlur'>; props: ToolProps }) {
  const { draft, setParameters } = props;
  const active = draft[spatial[id].flag] && getActiveTools(draft)[id] !== false;
  useLayoutEffect(() => {
    if (!active) setParameters([]);
    else if (id !== 'relight') setParameters(depthParameters[id]);
  }, [active, id, setParameters]);
  return (
    <>
      <MapToggle props={props} id={id} />
      {active && id === 'lensBlur' && <Lens {...props} />}
      {active && id === 'relight' && <Lights {...props} />}
    </>
  );
}
