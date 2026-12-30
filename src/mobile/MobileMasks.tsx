import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { v4 as uuid } from 'uuid';
import { Blend, Plus, SlidersHorizontal, Trash2, Eye, EyeOff, Undo2, Brush, Eraser } from 'lucide-react';
import { MaskMotion } from './MobileEffects';
import { MobileAiMask } from './MobileAiMask';
import { MaskTypePicker } from './ToolControls';
import { useSettingsStore } from '@rapidraw/store/useSettingsStore';
import { MASK_AI_TYPES, MASK_BASIC_TYPES, MASK_RANGE_TYPES } from '@rapidraw/components/panel/right/Masks';
import { Invokes } from '@rapidraw/types/invokes';
import { Mask, SubMaskMode, ToolType, type SubMask } from '@rapidraw/types/masks';
import {
  BasicAdjustment,
  CreativeAdjustment,
  Effect,
  ColorAdjustment,
  DetailsAdjustment,
  INITIAL_MASK_CONTAINER,
  setToolActive,
  type Adjustments,
  type Coord,
  type MaskContainer,
} from '@rapidraw/utils/adjustments';
import { sampleMaskReference } from '@rapidraw/utils/backendPayload';
import { getOrientedDimensions } from '@rapidraw/utils/cropUtils';
import { formatMaskTypeName, getSubMaskName } from '@rapidraw/utils/maskNames';
import { newPenPoint, penSegments, type PenPoint } from '@rapidraw/utils/maskShapes';
import {
  BRUSH_MODES,
  MAX_BRUSH_SIZE,
  changeBrushMode,
  createSubMask,
  geometryAnchor,
  geometryKey,
  getStrokeCenter,
  isAiSubMask,
  isBitmapSubMask,
  matchBrushFrame,
} from '@rapidraw/utils/maskUtils';
import type { MobileTool, Parameter, ToolProps } from './MobileTools';

const types = [...MASK_BASIC_TYPES, ...MASK_RANGE_TYPES];
export const button = 'mode-button inline-flex shrink-0 items-center justify-center gap-1';
export const row = 'tool-row';
const isRange = (type: Mask) => type === Mask.Color || type === Mask.Luminance;

function localParameters(id: string): Parameter[] {
  function effect(
    key: BasicAdjustment | ColorAdjustment | DetailsAdjustment | CreativeAdjustment | Effect,
    label: Parameter['label'],
    section: string,
    max = 100,
    step = 1,
    min = -max,
  ): Parameter {
    return {
      label,
      min,
      max,
      step,
      read: (a) => a.masks.find((mask) => mask.id === id)?.adjustments[key] ?? 0,
      write: (a, value) => ({
        ...a,
        masks: a.masks.map((mask) =>
          mask.id !== id
            ? mask
            : {
                ...mask,
                adjustments: {
                  ...mask.adjustments,
                  [key]: value,
                  activeTools: setToolActive(mask.adjustments.activeTools, section, true),
                },
              },
        ),
      }),
    };
  }
  return [
    effect(BasicAdjustment.Exposure, 'adjustments.basic.exposure', 'basic', 5, 0.01),
    effect(BasicAdjustment.Contrast, 'adjustments.basic.contrast', 'basic'),
    effect(BasicAdjustment.Highlights, 'adjustments.basic.highlights', 'basic'),
    effect(BasicAdjustment.Shadows, 'adjustments.basic.shadows', 'basic'),
    effect(BasicAdjustment.Whites, 'adjustments.basic.whites', 'basic'),
    effect(BasicAdjustment.Blacks, 'adjustments.basic.blacks', 'basic'),
    effect(BasicAdjustment.Brightness, 'adjustments.basic.brightness', 'basic', 5, 0.01),
    effect(ColorAdjustment.Temperature, 'adjustments.color.temperature', 'whiteBalance'),
    effect(ColorAdjustment.Tint, 'adjustments.color.tint', 'whiteBalance'),
    effect(ColorAdjustment.Hue, 'adjustments.color.hue', 'colorPresence', 180),
    effect(ColorAdjustment.Saturation, 'adjustments.color.saturation', 'colorPresence'),
    effect(ColorAdjustment.Vibrance, 'adjustments.color.vibrance', 'colorPresence'),
    effect(DetailsAdjustment.Clarity, 'adjustments.details.clarity', 'presence'),
    effect(DetailsAdjustment.Structure, 'adjustments.details.structure', 'presence'),
    effect(DetailsAdjustment.Dehaze, 'adjustments.details.dehaze', 'presence'),
    effect(CreativeAdjustment.GlowAmount, 'adjustments.effects.glow', 'creative', 100, 1, 0),
    effect(CreativeAdjustment.HalationAmount, 'adjustments.effects.halation', 'creative', 100, 1, 0),
    effect(Effect.PixelateAmount, 'adjustments.effects.pixelate', 'pixelate', 100, 1, 0),
    effect(Effect.MotionBlurAmount, 'adjustments.effects.motionBlur', 'motionBlur', 100, 1, 0),
    effect(Effect.MotionBlurAngle, 'adjustments.effects.motionBlurAngle', 'motionBlur', 90),
    effect(Effect.MotionBlurHighlights, 'adjustments.effects.motionBlurHighlights', 'motionBlur', 100, 1, 0),
    effect(Effect.MotionBlurDepth, 'adjustments.effects.motionBlurDepth', 'motionBlur', 100, 1, 0),
  ];
}

export function maskBounds({ draft, image }: ToolProps) {
  return draft.crop || { x: 0, y: 0, ...getOrientedDimensions(image.width, image.height, draft.orientationSteps) };
}

export function newComponent(type: Mask, props: ToolProps) {
  const bounds = maskBounds(props);
  const component = createSubMask(type, bounds);
  const p = component.parameters;
  p.anchor = geometryAnchor(props.draft);
  if (type === Mask.Linear)
    Object.assign(p, {
      startX: p.startX + bounds.x,
      startY: p.startY + bounds.y,
      endX: p.endX + bounds.x,
      endY: p.endY + bounds.y,
      range: Math.min(bounds.width, bounds.height) * 0.1,
    });
  if (type === Mask.Radial || type === Mask.Rectangle) {
    p.centerX += bounds.x;
    p.centerY += bounds.y;
    if (type === Mask.Radial) p.radiusY = bounds.height / 4;
  }
  if (isRange(type))
    Object.assign(p, {
      targetX: bounds.x + bounds.width / 2,
      targetY: bounds.y + bounds.height / 2,
      tolerance: 20,
      feather: 35,
      ...matchBrushFrame(props.draft),
    });
  return component;
}

export function MaskOverlay({
  mask,
  draft,
  bounds,
}: {
  mask: MaskContainer;
  draft: Adjustments;
  bounds: ReturnType<typeof maskBounds>;
}) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const pending = useRef<(() => Promise<void>) | null>(null);
  const busy = useRef(false);
  const { x, y, width, height } = bounds;
  useEffect(() => {
    let active = true;
    const scale = Math.min(1, 1024 / Math.max(width, height));
    const render = async () => {
      try {
        const buffer = await invoke<ArrayBuffer>(Invokes.GenerateMaskOverlay, {
          cropOffset: [x, y],
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
          scale,
          maskDef: mask,
          jsAdjustments: { ...draft, masks: [] },
        });
        if (active) {
          setUrl(buffer.byteLength ? URL.createObjectURL(new Blob([buffer], { type: 'image/png' })) : undefined);
          setFailed(false);
        }
      } catch {
        if (active) setFailed(true);
      }
    };
    pending.current = render;
    async function run() {
      if (busy.current) return;
      busy.current = true;
      while (pending.current) {
        const next = pending.current;
        pending.current = null;
        await next();
      }
      busy.current = false;
    }
    void run();
    return () => {
      active = false;
      pending.current = null;
    };
  }, [draft, mask, x, y, width, height]);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  if (failed) return <span role="alert">RR-MASK</span>;
  return url ? <img className="pointer-events-none absolute inset-0 h-full w-full" src={url} alt="" /> : null;
}

interface MaskControl {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  change: (value: number) => void;
}

type DragHandler = Pick<ToolProps, 'setDragging'>;

export function MaskSlider({ setDragging, ...control }: MaskControl & DragHandler) {
  return <MaskAdjustments choices={[control]} setDragging={setDragging} />;
}

function MaskAdjustments({ choices, setDragging }: { choices: MaskControl[] } & DragHandler) {
  const [index, setIndex] = useState(0);
  const selected = choices[index] ?? choices[0];
  const { label, value, min = 0, max = 100, step = 1, change } = selected;
  return (
    <div className="mask-slider">
      {choices.length > 1 ? (
        <select
          className="min-w-touch truncate bg-control px-2"
          value={choices.indexOf(selected)}
          aria-label={label}
          onChange={(event) => setIndex(Number(event.target.value))}
        >
          {choices.map((item, i) => (
            <option key={item.label} value={i}>
              {item.label}
            </option>
          ))}
        </select>
      ) : (
        <span>{label}</span>
      )}
      <input
        aria-label={label}
        className="min-w-touch flex-1"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => change(event.currentTarget.valueAsNumber)}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onLostPointerCapture={() => setDragging(false)}
      />
      <output dir="ltr" className="min-w-9 text-end tabular-nums">
        {Number(value.toFixed(2))}
      </output>
    </div>
  );
}

export interface ComponentProps extends ToolProps {
  component: SubMask;
  update: (patch: Partial<SubMask>) => void;
}

export function ManualComponent(
  props: ComponentProps & { findSource?: (sm: SubMask, variant: number) => void; inpaint?: boolean },
) {
  const { component, update, draft, setDragging, stage, startStroke } = props;
  const { t } = useTranslation();
  const { type, parameters: p = {} } = component;
  const stamp = !!props.findSource;
  const direct = stamp || type === Mask.Liquify || type === Mask.Retouch;
  const [placing, setPlacing] = useState(false);
  const [size, setSize] = useState(36);
  const [feather, setFeather] = useState(stamp ? 35 : 50);
  const [eraser, setEraser] = useState(false);
  const [live, setLive] = useState<Coord[]>([]);
  const [resolved, setResolved] = useState<{ original: SubMask; value: SubMask }>();
  const [failed, setFailed] = useState(false);
  const key = geometryKey(draft);
  const moved = p.anchor && geometryKey(p.anchor) !== key && !isBitmapSubMask(component);
  useEffect(() => {
    if (!moved) return;
    let active = true;
    invoke<SubMask[] | null>(Invokes.ReanchorSubMasks, { subMasks: [component], jsAdjustments: JSON.parse(key) })
      .then((value) => {
        if (active) setResolved({ original: component, value: value?.[0] ?? component });
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [component, key, moved]);
  const current = moved ? (resolved?.original === component ? resolved.value : undefined) : component;
  if (!current) return failed ? <p role="alert">RR-MASK</p> : null;
  const params = current.parameters ?? {};
  const bounds = maskBounds(props);
  const brush = direct || BRUSH_MODES.includes(type);
  const center = stamp ? getStrokeCenter(params.lines) : null;
  const source =
    stamp && params.sourceX !== undefined && params.sourceY !== undefined
      ? { x: params.sourceX, y: params.sourceY }
      : null;
  const marker = placing && live.length ? live[live.length - 1] : source;
  function changeLines(lines: Array<{ points: Coord[] }>) {
    const next = getStrokeCenter(lines);
    const anchor = center ?? lines[0]?.points[0];
    const parameters = { ...params, lines, anchor: geometryAnchor(draft) };
    if (source && next && anchor) {
      parameters.sourceX += next.x - anchor.x;
      parameters.sourceY += next.y - anchor.y;
    }
    if (props.findSource && next && !source) props.findSource({ ...component, parameters }, 0);
    else update({ parameters });
  }
  const shape = type === Mask.Radial || type === Mask.Rectangle;
  const linear = type === Mask.Linear;
  const pen = type === Mask.Pen;
  const range = isRange(type);
  const points: PenPoint[] = params.points ?? [];
  const handles: Coord[] = linear
    ? [
        { x: params.startX, y: params.startY },
        { x: params.endX, y: params.endY },
      ]
    : shape
      ? [{ x: params.centerX, y: params.centerY }]
      : range
        ? [{ x: params.targetX, y: params.targetY }]
        : points;
  function patch(change: Record<string, unknown>) {
    update({ parameters: { ...params, ...change, anchor: geometryAnchor(draft) } });
  }
  function start(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const pixel = bounds.width / rect.width;
    const point = (x: number, y: number) => ({
      x: bounds.x + (x - rect.left) * pixel,
      y: bounds.y + ((y - rect.top) * bounds.height) / rect.height,
    });
    const first = point(event.clientX, event.clientY);
    const hit = handles.findIndex((h) => Math.hypot(first.x - h.x, first.y - h.y) < 22 * pixel);
    const path = [first];
    startStroke(event, (x, y, phase) => {
      if (phase === 'cancel') {
        setLive([]);
        return;
      }
      const end = point(x, y);
      if (placing) {
        if (phase === 'move') return setLive([end]);
        setLive([]);
        setPlacing(false);
        patch({ sourceX: end.x, sourceY: end.y });
        return;
      }
      if (brush) path.push(end);
      if (phase === 'move') {
        setLive(brush ? [...path] : [first, end]);
        return;
      }
      setLive([]);
      if (brush) {
        const line = {
          points: path,
          brushSize: size * pixel,
          feather: feather / 100,
          tool: eraser ? ToolType.Eraser : ToolType.Brush,
          flow: type === Mask.Flow ? params.flow : undefined,
        };
        changeLines([...(params.lines ?? []), line]);
      } else if (linear) {
        if (hit === 0) patch({ startX: end.x, startY: end.y });
        else if (hit === 1) patch({ endX: end.x, endY: end.y });
        else if (Math.hypot(end.x - first.x, end.y - first.y) > pixel)
          patch({ startX: first.x, startY: first.y, endX: end.x, endY: end.y });
      } else if (shape) {
        const dx = Math.abs(end.x - first.x),
          dy = Math.abs(end.y - first.y);
        const resize = hit < 0 && dx > pixel && dy > pixel;
        patch({
          centerX: resize ? first.x : end.x,
          centerY: resize ? first.y : end.y,
          ...(resize ? (type === Mask.Radial ? { radiusX: dx, radiusY: dy } : { width: dx * 2, height: dy * 2 }) : {}),
        });
      } else if (pen) {
        if (hit === 0 && points.length >= 3 && !params.closed) patch({ closed: true });
        else if (hit >= 0) patch({ points: points.map((pt, i) => (i === hit ? { ...pt, ...end } : pt)) });
        else if (!params.closed) patch({ points: [...points, newPenPoint(end)] });
      } else if (range) {
        patch({ targetX: end.x, targetY: end.y, reference: undefined, ...matchBrushFrame(draft) });
      }
    });
  }
  const controls: MaskControl[] = [];
  function slider(name: string, label: string, min = 0, max = 100, multiplier = 1) {
    controls.push({
      label,
      value: Math.round((params[name] ?? 0) * multiplier),
      min,
      max,
      change: (v) => patch({ [name]: v / multiplier }),
    });
  }
  const edge = Math.max(bounds.width, bounds.height);
  if (brush) {
    controls.push(
      { label: t('editor.masks.brush.size'), value: size, min: 1, max: MAX_BRUSH_SIZE, change: setSize },
      { label: t('editor.masks.brush.feather'), value: feather, change: setFeather },
    );
  }
  if (type === Mask.Liquify) slider('pressure', t('editor.ai.params.pressure'), 1);
  if (type === Mask.Retouch) slider('intensity', t('editor.ai.params.intensity'), 1);
  if (type === Mask.Flow) slider('flow', t('editor.masks.params.flow'));
  if (type === Mask.MatchBrush || range) slider('tolerance', t('editor.masks.params.tolerance'), 1);
  if (range) {
    slider('grow', t('editor.masks.params.grow'), -100);
    slider('feather', t('editor.masks.params.feather'));
  }
  if (linear) slider('range', t('editor.masks.params.feather'), 1, edge);
  if (shape || pen) slider('feather', t('editor.masks.params.feather'), 0, 100, 100);
  if (shape) {
    slider(type === Mask.Radial ? 'radiusX' : 'width', t('editor.crop.custom.wTooltip'), 1, 2 * edge);
    slider(type === Mask.Radial ? 'radiusY' : 'height', t('editor.crop.custom.hTooltip'), 1, 2 * edge);
    slider('rotation', t('editor.crop.rotationHeading'), -180, 180);
  }
  if (type === Mask.Rectangle) slider('roundness', t('editor.masks.params.roundness'), 0, 100, 100);
  return (
    <>
      {props.primary &&
        controls.length > 0 &&
        createPortal(<MaskAdjustments key={type} choices={controls} setDragging={setDragging} />, props.primary)}
      {stage &&
        (brush || shape || linear || pen || range) &&
        createPortal(
          <svg
            className="absolute inset-0 h-full w-full"
            viewBox={[bounds.x, bounds.y, bounds.width, bounds.height].join(' ')}
            preserveAspectRatio="none"
            onPointerDown={start}
          >
            {linear && (
              <line
                x1={params.startX}
                y1={params.startY}
                x2={params.endX}
                y2={params.endY}
                stroke="white"
                vectorEffect="non-scaling-stroke"
                strokeWidth="2"
              />
            )}
            {pen &&
              penSegments(points, params.closed).map(([a, b, c, d], i) => (
                <path
                  key={i}
                  d={`M${a.x},${a.y} C${b.x},${b.y} ${c.x},${c.y} ${d.x},${d.y}`}
                  fill="none"
                  stroke="white"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            {handles.map(({ x, y }, i) => (
              <circle
                key={i}
                cx={x}
                cy={y}
                r={(8 * bounds.width) / (stage.clientWidth * props.zoom)}
                fill="var(--color-accent)"
                stroke="black"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {marker && (
              <>
                {center && (
                  <line
                    x1={center.x}
                    y1={center.y}
                    x2={marker.x}
                    y2={marker.y}
                    stroke="white"
                    vectorEffect="non-scaling-stroke"
                    strokeDasharray="4 3"
                  />
                )}
                <circle
                  cx={marker.x}
                  cy={marker.y}
                  r={(10 * bounds.width) / (stage.clientWidth * props.zoom)}
                  fill="none"
                  stroke="var(--color-accent)"
                  strokeWidth="2"
                  vectorEffect="non-scaling-stroke"
                />
                <circle
                  cx={marker.x}
                  cy={marker.y}
                  r={(2 * bounds.width) / (stage.clientWidth * props.zoom)}
                  fill="var(--color-accent)"
                />
              </>
            )}
            {!placing && live.length > 0 && (
              <polyline
                points={live.map((pt) => pt.x + ',' + pt.y).join(' ')}
                stroke={eraser ? 'white' : '#ff4747'}
                strokeOpacity=".65"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={(brush ? size : 3) / props.zoom}
                vectorEffect="non-scaling-stroke"
                fill="none"
              />
            )}
          </svg>,
          stage,
        )}
      {brush &&
        props.toolbar &&
        createPortal(
          <>
            {!props.findSource && (
              <button
                className="icon-button"
                aria-pressed={eraser}
                aria-label={t('editor.masks.brush.eraser')}
                onClick={() => setEraser(!eraser)}
              >
                {eraser ? <Eraser /> : <Brush />}
              </button>
            )}
            <button
              className="icon-button"
              disabled={!params.lines?.length}
              aria-label={t('contextMenus.editor.undo')}
              onClick={() => changeLines(params.lines.slice(0, -1))}
            >
              <Undo2 />
            </button>
          </>,
          props.toolbar,
        )}
      {brush && props.findSource && (
        <div className={row}>
          <button className={button} aria-pressed={placing} onClick={() => setPlacing(!placing)}>
            {t('video.stampTracking.source')}
          </button>
          <button
            className={button}
            disabled={!center}
            onClick={() => {
              setPlacing(false);
              props.findSource?.(current, (params.sourceVariant ?? 0) + 1);
            }}
          >
            {t('editor.ai.cloneHeal.newSource')}
          </button>
        </div>
      )}
      {brush && !direct && !props.inpaint && (
        <div className={row}>
          {BRUSH_MODES.map((mode) => (
            <button
              key={mode}
              className={button}
              aria-pressed={mode === type}
              onClick={() => update(changeBrushMode(current, mode, draft))}
            >
              {formatMaskTypeName(mode)}
            </button>
          ))}
        </div>
      )}
      {type === Mask.Liquify && (
        <div className={row}>
          {(['push', 'pinch', 'expand', 'twirl'] as const).map((mode) => (
            <button
              key={mode}
              className={button}
              aria-pressed={(params.liquifyMode ?? 'push') === mode}
              onClick={() => patch({ liquifyMode: mode })}
            >
              {t(`editor.ai.liquify.modes.${mode}`)}
            </button>
          ))}
        </div>
      )}
      {pen && (
        <button
          className={button}
          disabled={!points.length}
          onClick={() => patch({ points: points.slice(0, -1), closed: false })}
        >
          {t('editor.masks.pen.deletePoint')}
        </button>
      )}
    </>
  );
}

function Masks(props: ToolProps) {
  const { draft, setDraft, setParameters, setDragging, stage } = props;
  const { t } = useTranslation();
  const free = useSettingsStore((s) => s.appSettings?.aiProvider === 'ai-free');
  const [candidate, setCandidate] = useState<SubMask>();
  const [selected, setSelected] = useState<string>();
  const [part, setPart] = useState<string>();
  const [effects, setEffects] = useState(false);
  const [overlay, setOverlay] = useState(true);
  const [adding, setAdding] = useState<'mask' | 'part'>();
  const masks = draft.masks;
  const mask = masks.find((m) => m.id === selected) ?? masks[0];
  const component = mask?.subMasks.find((sm) => sm.id === part) ?? mask?.subMasks[0];
  const sampling = useRef(0);
  useLayoutEffect(
    () => () => {
      sampling.current++;
    },
    [],
  );
  function select(id: string, subId?: string) {
    setCandidate(undefined);
    setSelected(id);
    setPart(subId);
    setAdding(undefined);
    setEffects(false);
    setOverlay(true);
    setParameters([]);
  }
  function edit(change: Partial<MaskContainer>) {
    setDraft({ ...draft, masks: masks.map((m) => (m === mask ? { ...m, ...change } : m)) });
  }
  async function sample(sm: SubMask) {
    const { targetX, targetY } = sm.parameters;
    const request = ++sampling.current;
    props.setPending(true);
    const reference = await sampleMaskReference(draft, targetX, targetY);
    if (request !== sampling.current) return false;
    props.setPending(false);
    sm.parameters = { ...sm.parameters, reference: reference ?? undefined };
    return true;
  }
  async function update(patch: Partial<SubMask>) {
    const next = { ...component, ...patch };
    if (isRange(next.type) && patch.parameters && !next.parameters.reference && !(await sample(next))) return;
    edit({ subMasks: mask.subMasks.map((sm) => (sm === component ? next : sm)) });
  }
  async function add(type: Mask) {
    const sm = newComponent(type, props);
    if (isRange(type) && !(await sample(sm))) return;
    if (isAiSubMask(sm)) {
      if (type === Mask.AiDepth)
        Object.assign(sm.parameters, { minDepth: 20, maxDepth: 80, minFade: 15, maxFade: 15, feather: 10 });
      setCandidate(sm);
    } else insert(sm);
  }
  function insert(sm: SubMask) {
    if (adding === 'part' && mask) {
      edit({ subMasks: [...mask.subMasks, sm] });
      select(mask.id, sm.id);
    } else {
      const next = {
        ...INITIAL_MASK_CONTAINER,
        id: uuid(),
        name: t('editor.masks.patches.maskName', { count: masks.length + 1 }),
        subMasks: [sm],
      };
      setDraft({ ...draft, masks: [...masks, next] });
      select(next.id, sm.id);
    }
  }
  if (candidate)
    return (
      <div className="space-y-1 px-3 py-2">
        <button className={button} onClick={() => setCandidate(undefined)}>
          {formatMaskTypeName(candidate.type)} ×
        </button>
        <MobileAiMask {...props} component={candidate} update={(patch) => insert({ ...candidate, ...patch })} />
      </div>
    );
  const picker = adding || !mask;
  const target = effects ? mask : component;
  const change = effects ? edit : update;
  return (
    <div className="space-y-1 px-3 py-2 text-zinc-100">
      {mask && (
        <div className={row}>
          <select
            className="min-h-touch min-w-0 grow basis-32 rounded-control bg-control px-2"
            value={mask.id}
            onChange={(event) => select(event.target.value)}
            aria-label={t('editor.masks.masksTitle')}
          >
            {masks.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <button
            className={button}
            aria-label={t('editor.masks.addNewMask')}
            aria-pressed={adding === 'mask'}
            onClick={() => setAdding(adding === 'mask' ? undefined : 'mask')}
          >
            <Plus />
          </button>
          <button
            className={button}
            aria-label={t('settings.keybinds.actions.toggle_mask_overlay')}
            aria-pressed={overlay}
            onClick={() => setOverlay(!overlay)}
          >
            <Blend />
          </button>
          <button
            className={button}
            aria-label={t('editor.masks.maskAdjustmentsTitle')}
            aria-pressed={effects}
            onClick={() => {
              setAdding(undefined);
              setEffects(!effects);
              setParameters(effects ? [] : localParameters(mask.id));
              setOverlay(effects);
            }}
          >
            <SlidersHorizontal />
          </button>
        </div>
      )}
      {mask && !effects && (
        <div className={row}>
          <button
            className={button}
            aria-label={t('editor.masks.actions.addNewComponent')}
            aria-pressed={adding === 'part'}
            onClick={() => setAdding(adding === 'part' ? undefined : 'part')}
          >
            <Plus />
          </button>
          {mask.subMasks.map((sm, i) => (
            <button
              className={button}
              key={sm.id}
              aria-pressed={!picker && component === sm}
              onClick={() => select(mask.id, sm.id)}
            >
              {i + 1} · {getSubMaskName(sm)}
            </button>
          ))}
        </div>
      )}
      {picker ? (
        <MaskTypePicker types={free ? types : [...types, ...MASK_AI_TYPES]} add={add} />
      ) : (
        <>
          {stage &&
            overlay &&
            mask.visible &&
            createPortal(<MaskOverlay key={mask.id} draft={draft} mask={mask} bounds={maskBounds(props)} />, stage)}
          {effects && <MaskMotion props={props} mask={mask} />}
          {!effects &&
            component &&
            (isAiSubMask(component) ? (
              !free && <MobileAiMask key={component.id} {...props} component={component} update={update} />
            ) : (
              <ManualComponent key={component.id} {...props} component={component} update={update} />
            ))}
          {target && (
            <>
              <div className={row}>
                <button
                  className={button}
                  aria-pressed={target.invert}
                  onClick={() => change({ invert: !target.invert })}
                >
                  {t(effects ? 'editor.masks.settings.invertMask' : 'editor.masks.settings.invertComponent')}
                </button>
                <button
                  className={button}
                  aria-label={t(
                    effects
                      ? target.visible
                        ? 'editor.masks.actions.hideMask'
                        : 'editor.masks.actions.showMask'
                      : target.visible
                        ? 'editor.masks.actions.hideComponent'
                        : 'editor.masks.actions.showComponent',
                  )}
                  onClick={() => change({ visible: !target.visible })}
                >
                  {target.visible ? <Eye /> : <EyeOff />}
                </button>
                <button
                  className={button}
                  aria-label={t(
                    effects || mask.subMasks.length === 1
                      ? 'editor.masks.actions.deleteMask'
                      : 'editor.masks.actions.deleteComponent',
                  )}
                  onClick={() => {
                    if (effects || mask.subMasks.length === 1)
                      setDraft({ ...draft, masks: masks.filter((m) => m !== mask) });
                    else edit({ subMasks: mask.subMasks.filter((sm) => sm !== component) });
                    select(mask.id);
                  }}
                >
                  <Trash2 />
                </button>
              </div>
              <MaskSlider
                label={t('editor.masks.settings.opacity')}
                value={target.opacity}
                change={(opacity) => change({ opacity })}
                setDragging={setDragging}
              />
              {!effects && mask.subMasks.length > 1 && (
                <div className={row}>
                  {(
                    [
                      [SubMaskMode.Additive, 'editor.masks.actions.switchToAdd'],
                      [SubMaskMode.Subtractive, 'editor.masks.actions.switchToSubtract'],
                      [SubMaskMode.Intersect, 'editor.masks.actions.switchToIntersect'],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      className={button}
                      key={mode}
                      aria-pressed={component.mode === mode}
                      onClick={() => update({ mode })}
                    >
                      {t(label)}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

export const maskTool: MobileTool = { label: 'editor.masks.masksTitle', Icon: Blend, Panel: Masks };
