import { createPortal } from 'react-dom';
import { mobileError } from './MobileDiagnostics';
import { ImportResource } from './MobileResources';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Crop,
  WandSparkles,
  FlipHorizontal,
  FlipVertical,
  Move,
  RotateCcw,
  RotateCw,
  ScanLine,
  Cuboid,
  X,
  Scaling,
  Aperture,
  Undo2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Invokes } from '@rapidraw/types/invokes';
import {
  INITIAL_ADJUSTMENTS,
  TransformAdjustment,
  LensAdjustment,
  pickCropGeometry,
  type Adjustments,
  type Coord,
  type GuideLine,
} from '@rapidraw/utils/adjustments';
import {
  calculateStraightenAngle,
  calculateAreaPreservingCrop,
  calculateCenteredCrop,
  fitCropTowards,
  getOrientedDimensions,
  isCropWithinBounds,
  MAX_FINE_ROTATION,
  moveCropInsideBounds,
  normalizeCropChange,
  resolveAspectRatio,
  withRotation,
} from '@rapidraw/utils/cropUtils';
import { useImageCoordinates } from './useImageCoordinates';
import { slider, type MobileTool, type ToolProps } from './MobileTools';

const strip = 'tool-row gap-1 p-2 text-sm';
const button = 'mode-button grid min-w-touch shrink-0 place-items-center';
const percent = (value: number) => value * 100 + '%';

function CropHandles({ image, draft, setDraft, setDragging, zoom }: ToolProps) {
  const { width: w, height: h } = getOrientedDimensions(image.width, image.height, draft.orientationSteps);
  const ratio = resolveAspectRatio(draft.aspectRatio, image, draft.orientationSteps);
  const [live, setLive] = useState<Adjustments['crop']>(null);
  const crop: NonNullable<Adjustments['crop']> = live ?? draft.crop ?? { unit: 'px', x: 0, y: 0, width: w, height: h };
  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; start: typeof crop; x: number; y: number; sx: number; sy: number } | null>(null);
  function begin(e: PointerEvent, sx: number, sy: number) {
    e.stopPropagation();
    if (drag.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, start: crop, x: e.clientX, y: e.clientY, sx, sy };
    setDragging(true);
  }
  function move(e: PointerEvent) {
    if (drag.current?.id !== e.pointerId) return;
    const { start, x, y, sx, sy } = drag.current;
    const rect = area.current!.getBoundingClientRect();
    const dx = ((e.clientX - x) * w) / rect.width,
      dy = ((e.clientY - y) * h) / rect.height;
    if (!sx && !sy) {
      setLive(moveCropInsideBounds(start, dx, dy, w, h, draft.rotation));
      return;
    }
    let width = start.width + dx * sx,
      height = start.height + dy * sy;
    if (ratio) {
      if (Math.abs(dx) > Math.abs(dy * ratio)) height = width / ratio;
      else width = height * ratio;
    }
    width = Math.round(width);
    height = Math.round(height);
    if (width < 1 || height < 1) return;
    const next = {
      ...start,
      x: start.x + (sx < 0 ? start.width - width : 0),
      y: start.y + (sy < 0 ? start.height - height : 0),
      width,
      height,
    };
    setLive(
      fitCropTowards(
        start,
        next,
        (c) =>
          c.x >= 0 &&
          c.y >= 0 &&
          c.x + c.width <= w &&
          c.y + c.height <= h &&
          isCropWithinBounds(c, w, h, draft.rotation),
      ),
    );
  }
  function end(e: PointerEvent) {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    if (live && e.type === 'pointerup') {
      const next = {
        ...live,
        x: Math.max(0, Math.round(live.x)),
        y: Math.max(0, Math.round(live.y)),
        width: Math.round(live.width),
        height: Math.round(live.height),
      };
      setDraft({
        ...draft,
        crop: normalizeCropChange(draft.crop, next, image.width, image.height, draft.orientationSteps, draft.rotation),
      });
    }
    setLive(null);
    setDragging(false);
  }
  return (
    <div
      ref={area}
      className="pointer-events-none absolute inset-0 overflow-hidden"
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      <div
        className="absolute border border-white shadow-[0_0_0_100vmax_rgba(0,0,0,.58)]"
        style={{
          left: percent(crop.x / w),
          top: percent(crop.y / h),
          width: percent(crop.width / w),
          height: percent(crop.height / h),
        }}
      >
        <div className="absolute inset-x-1/3 inset-y-0 border-x border-white/60" />
        <div className="absolute inset-y-1/3 inset-x-0 border-y border-white/60" />
        {[
          [0, 0],
          [-1, -1],
          [1, -1],
          [-1, 1],
          [1, 1],
        ].map(([sx, sy]) => (
          <div
            key={sx + ',' + sy}
            className="pointer-events-auto absolute icon-button"
            style={{
              left: percent((sx + 1) / 2),
              top: percent((sy + 1) / 2),
              transform: 'translate(-50%, -50%) scale(' + 1 / zoom + ')',
            }}
            onPointerDown={(e) => begin(e, sx, sy)}
          >
            {sx ? (
              <div className="size-6 rounded-full border-2 border-black/40 bg-accent" />
            ) : (
              <Move className="rounded-full bg-black/50 p-1" size={32} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function CropPanel({ toolbar, image, draft, setDraft }: ToolProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [message, setMessage] = useState('');
  const { orientationSteps, rotation, crop, aspectRatio } = draft;
  function turn(direction: number) {
    const { width, height } = getOrientedDimensions(image.width, image.height, orientationSteps);
    setDraft({
      ...draft,
      orientationSteps: (orientationSteps + direction + 4) % 4,
      aspectRatio: aspectRatio ? 1 / aspectRatio : aspectRatio,
      flipHorizontal: draft.flipVertical,
      flipVertical: draft.flipHorizontal,
      crop: crop && {
        ...crop,
        width: crop.height,
        height: crop.width,
        x: direction > 0 ? height - crop.y - crop.height : crop.y,
        y: direction > 0 ? crop.x : width - crop.x - crop.width,
      },
    });
  }
  function changeRatio(next: number | null) {
    const ratio = resolveAspectRatio(next, image, orientationSteps);
    const args = [image.width, image.height, orientationSteps, ratio, rotation] as const;
    setDraft({
      ...draft,
      aspectRatio: next,
      crop: ratio ? (calculateAreaPreservingCrop(...args, crop) ?? calculateCenteredCrop(...args)) : crop,
    });
  }
  async function straighten() {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage('');
    try {
      const angle = await invoke<number | null>(Invokes.CalculateAutoStraighten, { jsAdjustments: draft });
      if (controller.signal.aborted) return;
      if (angle === null) setMessage(t('editor.crop.autoStraightenNoLines'));
      else setDraft((current) => (current === draft ? withRotation(current, image, angle) : current));
    } catch (error) {
      setMessage(t('editor.crop.autoStraightenFailed', { error: mobileError(error) }));
    } finally {
      setBusy(false);
    }
  }
  const ratios = [
    [1, 1],
    [4, 3],
    [3, 2],
    [5, 4],
    [16, 9],
    [21, 9],
    [65, 24],
  ].flatMap(([w, h]) =>
    w === h
      ? [[w, h]]
      : [
          [w, h],
          [h, w],
        ],
  );
  const custom = aspectRatio && !ratios.some(([w, h]) => w / h === aspectRatio);
  return (
    <>
      {toolbar &&
        createPortal(
          <select
            className="min-w-touch max-w-36 truncate bg-control px-2 text-sm"
            aria-label={t('editor.crop.aspectRatioHeading')}
            value={aspectRatio ?? 'free'}
            onChange={({ currentTarget }) =>
              changeRatio(currentTarget.value === 'free' ? null : Number(currentTarget.value))
            }
          >
            <option value="free">{t('editor.crop.presets.free.name')}</option>
            <option value="0">{t('editor.crop.presets.original.name')}</option>
            {ratios.map(([w, h]) => (
              <option key={w / h} value={w / h} dir="ltr">
                {w}:{h}
              </option>
            ))}
            {custom ? <option value={aspectRatio}>{aspectRatio.toFixed(2)}</option> : null}
          </select>,
          toolbar,
        )}
      <div className="tool-row justify-evenly gap-1 p-1 text-sm">
        <button className={button} aria-label={t('editor.crop.labels.rotateLeft')} onClick={() => turn(-1)}>
          <RotateCcw />
        </button>
        <button className={button} aria-label={t('editor.crop.labels.rotateRight')} onClick={() => turn(1)}>
          <RotateCw />
        </button>
        <button
          className={button}
          aria-label={t('editor.crop.labels.flipHoriz')}
          aria-pressed={draft.flipHorizontal}
          onClick={() => setDraft({ ...draft, flipHorizontal: !draft.flipHorizontal })}
        >
          <FlipHorizontal />
        </button>
        <button
          className={button}
          aria-label={t('editor.crop.labels.flipVert')}
          aria-pressed={draft.flipVertical}
          onClick={() => setDraft({ ...draft, flipVertical: !draft.flipVertical })}
        >
          <FlipVertical />
        </button>
        <button
          className={button}
          aria-label={t('editor.crop.resetTooltip')}
          onClick={() => setDraft({ ...draft, ...pickCropGeometry(INITIAL_ADJUSTMENTS) })}
        >
          <Undo2 />
        </button>
        <button
          className={button}
          disabled={busy}
          aria-label={t('editor.crop.tooltips.autoStraighten')}
          onClick={straighten}
        >
          <WandSparkles />
        </button>
      </div>
      {message && (
        <p role="status" className="px-3 text-sm text-accent">
          {message}
        </p>
      )}
    </>
  );
}

const corrections = [
  [
    'distortion',
    LensAdjustment.LensDistortionEnabled,
    slider(LensAdjustment.LensDistortionAmount, 'modals.lensCorrection.distortion', 0, 200),
  ],
  [
    'tca',
    LensAdjustment.LensTcaEnabled,
    slider(LensAdjustment.LensTcaAmount, 'modals.lensCorrection.chromaticAberration', 0, 200),
  ],
  [
    'vignetting',
    LensAdjustment.LensVignetteEnabled,
    slider(LensAdjustment.LensVignetteAmount, 'modals.lensCorrection.vignetting', 0, 200),
  ],
] as const;

type LensInfo = { maker: string; model: string; distortion: boolean; tca: boolean; vignetting: boolean };

function LensPanel({ path, draft, setDraft, setParameters, refreshResources }: ToolProps) {
  const { t } = useTranslation();
  const { lensCorrectionMode, lensMaker, lensModel } = draft;
  const manual = lensCorrectionMode === 'manual';
  const [revision, refresh] = useState(0);
  const [makers, setMakers] = useState<string[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [info, setInfo] = useState<LensInfo | null>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!manual) return;
    let active = true;
    invoke<string[]>('get_lensfun_makers')
      .then((items) => {
        if (active) setMakers(items);
      })
      .catch((e) => {
        if (active) setError(mobileError(e));
      });
    return () => {
      active = false;
    };
  }, [manual, revision]);
  useEffect(() => {
    if (!manual || !lensMaker) return;
    let active = true;
    invoke<string[]>('get_lensfun_lenses_for_maker', { maker: lensMaker })
      .then((items) => {
        if (active) setModels(items);
      })
      .catch((e) => {
        if (active) setError(mobileError(e));
      });
    return () => {
      active = false;
    };
  }, [manual, lensMaker, revision]);
  useEffect(() => {
    let active = true;
    invoke<LensInfo | null>('get_lens_correction_info', {
      path,
      selection: { lensCorrectionMode, lensMaker, lensModel },
    })
      .then((profile) => {
        if (!active) return;
        setInfo(profile);
        setParameters(
          corrections
            .filter(([key]) => profile?.[key])
            .map(([, enabled, param]) => ({
              ...param,
              write: (a, value) => ({ ...param.write(a, value), [enabled]: true }),
            })),
        );
      })
      .catch((e) => {
        if (active) setError(mobileError(e));
      });
    return () => {
      active = false;
    };
  }, [path, lensCorrectionMode, lensMaker, lensModel, setParameters, revision]);
  function select(patch: Partial<Adjustments>) {
    setError('');
    setInfo(undefined);
    setParameters([]);
    setDraft({ ...draft, ...patch, lensNoZoomOut: false });
  }
  return (
    <>
      <div className={strip}>
        {(['auto', 'manual'] as const).map((mode) => (
          <button
            key={mode}
            className={button}
            aria-pressed={mode === lensCorrectionMode}
            onClick={() => {
              if (mode !== lensCorrectionMode) select({ lensCorrectionMode: mode });
            }}
          >
            {t(mode === 'auto' ? 'modals.lensCorrection.modeAuto' : 'modals.lensCorrection.modeManual')}
          </button>
        ))}
      </div>
      <div className={strip}>
        <ImportResource
          lens
          refresh={() => {
            refresh((n) => n + 1);
            setError('');
            refreshResources();
          }}
        />
        {manual ? (
          <>
            <select
              className="mode-button min-w-0 grow basis-48"
              aria-label={t('modals.lensCorrection.selectManufacturer')}
              value={lensMaker ?? ''}
              onChange={(e) => {
                setModels([]);
                select({ lensMaker: e.target.value || null, lensModel: null });
              }}
            >
              <option value="">{t('modals.lensCorrection.selectManufacturer')}</option>
              {makers.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            {lensMaker && (
              <select
                className="mode-button min-w-0 grow basis-60"
                aria-label={t('modals.lensCorrection.selectLensModel')}
                value={lensModel ?? ''}
                onChange={(e) => select({ lensModel: e.target.value || null })}
              >
                <option value="">{t('modals.lensCorrection.selectLensModel')}</option>
                {models.map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            )}
          </>
        ) : (
          info && (
            <span>
              {info.maker} {info.model}
            </span>
          )
        )}
      </div>
      {error ? (
        <p role="alert" className="p-2 text-error">
          {error}
        </p>
      ) : info ? (
        <div className={strip}>
          {corrections.map(
            ([key, enabled, param]) =>
              info[key] && (
                <button
                  key={key}
                  className={button}
                  aria-pressed={draft[enabled]}
                  onClick={() => setDraft({ ...draft, [enabled]: !draft[enabled] })}
                >
                  {t(param.label)}
                </button>
              ),
          )}
        </div>
      ) : (
        (!manual || lensModel) && (
          <p className="p-2 text-sm">
            {t(
              info === undefined ? 'modals.lensCorrection.detectingExif' : 'modals.lensCorrection.lensProfileNotFound',
            )}
          </p>
        )
      )}
    </>
  );
}

export const geometryTools: MobileTool[] = [
  {
    label: 'editor.crop.title',
    Icon: Crop,
    uncropped: true,
    Overlay: CropHandles,
    Panel: CropPanel,
    parameters: (image) => [
      {
        ...slider('rotation', 'editor.crop.rotationHeading', -MAX_FINE_ROTATION, MAX_FINE_ROTATION, 0.1),
        write: (a, angle) => withRotation(a, image, angle),
      },
    ],
  },
  { label: 'editor.crop.tooltips.straighten', Icon: ScanLine, uncropped: true, Action: Level },
  { label: 'modals.transform.guided', Icon: Cuboid, uncropped: true, Overlay: Guides, Panel: GuidePanel },
  {
    label: 'modals.transform.title',
    Icon: Scaling,
    parameters: [
      slider(TransformAdjustment.TransformVertical, 'modals.transform.vertical', -100, 100),
      slider(TransformAdjustment.TransformHorizontal, 'modals.transform.horizontal', -100, 100),
      slider(TransformAdjustment.TransformDistortion, 'modals.transform.distortion', -100, 100),
      slider(TransformAdjustment.TransformRotate, 'modals.transform.rotate', -45, 45, 0.1),
      slider(TransformAdjustment.TransformAspect, 'modals.transform.aspect', -100, 100),
      slider(TransformAdjustment.TransformScale, 'modals.transform.scale', 50, 150),
      slider(TransformAdjustment.TransformXOffset, 'modals.transform.xAxis', -100, 100),
      slider(TransformAdjustment.TransformYOffset, 'modals.transform.yAxis', -100, 100),
    ],
  },
  { label: 'modals.lensCorrection.title', Icon: Aperture, Panel: LensPanel },
];

function LineHandles({
  p1,
  p2,
  zoom,
  setDragging,
  change,
}: {
  p1: Coord;
  p2: Coord;
  zoom: number;
  setDragging: ToolProps['setDragging'];
  change: (end: 'p1' | 'p2', point: Coord) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: number; end: 'p1' | 'p2'; point: Coord } | null>(null);
  function position(e: PointerEvent) {
    const rect = ref.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  }
  function end(e: PointerEvent) {
    if (e.pointerId !== drag?.id) return;
    if (e.type === 'pointerup') change(drag.end, position(e));
    setDrag(null);
    setDragging(false);
  }
  const points = { p1, p2 };
  if (drag) points[drag.end] = drag.point;
  return (
    <div
      ref={ref}
      className="pointer-events-none absolute inset-0"
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onPointerMove={(e) => {
        if (e.pointerId === drag?.id) setDrag({ ...drag, point: position(e) });
      }}
    >
      <svg className="absolute inset-0 h-full w-full">
        <line
          x1={percent(points.p1.x)}
          y1={percent(points.p1.y)}
          x2={percent(points.p2.x)}
          y2={percent(points.p2.y)}
          stroke="var(--color-accent)"
          strokeWidth={2 / zoom}
        />
      </svg>
      {(['p1', 'p2'] as const).map((key) => (
        <div
          key={key}
          className="pointer-events-auto absolute icon-button"
          style={{
            left: percent(points[key].x),
            top: percent(points[key].y),
            transform: 'translate(-50%, -50%) scale(' + 1 / zoom + ')',
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
            if (drag) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
            setDrag({ id: e.pointerId, end: key, point: points[key] });
          }}
        >
          <div className="size-4 rounded-full border-2 border-white bg-accent shadow-md" />
        </div>
      ))}
    </div>
  );
}

function Level({ stage, image, draft, setDraft, zoom, setDragging }: ToolProps) {
  const [line, setLine] = useState({ p1: { x: 0.2, y: 0.5 }, p2: { x: 0.8, y: 0.5 } });
  const { width, height } = getOrientedDimensions(image.width, image.height, draft.orientationSteps);
  const { t } = useTranslation();
  return (
    <>
      {stage &&
        createPortal(
          <LineHandles
            {...line}
            zoom={zoom}
            setDragging={setDragging}
            change={(end, point) => setLine({ ...line, [end]: point })}
          />,
          stage,
        )}
      <button
        disabled={!stage}
        className={button}
        onClick={() => {
          const delta = calculateStraightenAngle((line.p2.x - line.p1.x) * width, (line.p2.y - line.p1.y) * height);
          setDraft(
            withRotation(
              draft,
              image,
              Math.max(-MAX_FINE_ROTATION, Math.min(MAX_FINE_ROTATION, draft.rotation + delta)),
            ),
          );
          setLine({ p1: { x: 0.2, y: 0.5 }, p2: { x: 0.8, y: 0.5 } });
        }}
      >
        {t('modals.transform.apply')}
      </button>
    </>
  );
}

function withGuides(draft: Adjustments, lines: GuideLine[]) {
  return { ...draft, guidedPerspective: { ...draft.guidedPerspective, lines, enabled: lines.length >= 2 } };
}

function GuidePanel({ draft, setDraft }: ToolProps) {
  const { t } = useTranslation();
  const { lines } = draft.guidedPerspective;
  const isVertical = (line: GuideLine) =>
    draft.orientationSteps % 2 ? line.type === 'horizontal' : line.type === 'vertical';
  return (
    <div className={strip}>
      {(['vertical', 'horizontal'] as const).map((type) => {
        const existing = lines.filter((line) => line.type === type);
        const vertical = type === 'vertical';
        const shownVertical = draft.orientationSteps % 2 ? !vertical : vertical;
        const axis = vertical ? 'x' : 'y';
        const first = existing[0];
        const offset = first && first.p1[axis] + first.p2[axis] < 1 ? 2 / 3 : 1 / 3;
        const point = (v: number) => (vertical ? { x: offset, y: v } : { x: v, y: offset });
        return (
          <button
            key={type}
            className={button}
            disabled={existing.length >= 2}
            onClick={() =>
              setDraft(
                withGuides(draft, [...lines, { id: crypto.randomUUID(), type, p1: point(0.25), p2: point(0.75) }]),
              )
            }
          >
            {t(shownVertical ? 'modals.transform.vertical' : 'modals.transform.horizontal')}
          </button>
        );
      })}
      {lines.map((l, i) => (
        <button
          key={l.id}
          className={button}
          onClick={() =>
            setDraft(
              withGuides(
                draft,
                lines.filter((other) => other !== l),
              ),
            )
          }
        >
          <span className="flex items-center gap-1">
            <X size={16} />
            {t(isVertical(l) ? 'editor.guided.verticalLine' : 'editor.guided.horizontalLine', { index: i + 1 })}
          </span>
        </button>
      ))}
    </div>
  );
}

function Guides({ image, draft, setDraft, zoom, setDragging }: ToolProps) {
  const map = useImageCoordinates(image, draft, true);
  const [message, setMessage] = useState('');
  const { t } = useTranslation();
  if (!map) return null;
  if ('error' in map) return <p role="alert">{map.error}</p>;
  const { lines } = draft.guidedPerspective;
  return (
    <>
      {lines.map((line, i) => (
        <LineHandles
          key={line.id}
          p1={map.toView(line.p1)}
          p2={map.toView(line.p2)}
          zoom={zoom}
          setDragging={setDragging}
          change={(end, point) => {
            const next = { ...line, [end]: map.toImage(point) };
            const dx = Math.abs(next.p1.x - next.p2.x) * image.width,
              dy = Math.abs(next.p1.y - next.p2.y) * image.height;
            const slope = line.type === 'vertical' ? dx / dy : dy / dx;
            if (
              !(slope <= Math.tan((35 * Math.PI) / 180)) ||
              Math.hypot(dx, dy) < 0.02 * Math.hypot(image.width, image.height)
            ) {
              setMessage(t('editor.guided.toast.angleRejected'));
              return;
            }
            setMessage('');
            setDraft(
              withGuides(
                draft,
                lines.map((l, index) => (index === i ? next : l)),
              ),
            );
          }}
        />
      ))}
      {message && (
        <p role="alert" className="absolute bottom-1 bg-black/70 p-2 text-sm">
          {message}
        </p>
      )}
    </>
  );
}
