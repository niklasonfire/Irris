import { createPortal } from 'react-dom';
import { useRef, useState, type PointerEvent } from 'react';
import { Minus, Plus, RotateCcw, Spline, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  ActiveChannel,
  DEFAULT_PARAMETRIC_CURVE,
  DEFAULT_PARAMETRIC_CURVE_SETTINGS,
  getDefaultCurves,
  type Adjustments,
  type Coord,
} from '@rapidraw/utils/adjustments';
import { CHANNEL_COLORS, getCurvePath, withCurveMode, withParametricSettings } from '../utils/curves';
import { activate, enabled, type MobileTool, type Parameter, type ToolProps } from './MobileTools';

const ranges = ['whiteLevel', 'highlights', 'lights', 'darks', 'shadows', 'blackLevel'] as const;
const splits = ['split1', 'split2', 'split3'] as const;

function controls(a: Adjustments, channel: ActiveChannel): Parameter[] {
  if (a.curveMode !== 'parametric') return [];
  return ranges
    .map((key): Parameter => ({
      label: `adjustments.curves.params.${key}`,
      min: key === 'blackLevel' ? 0 : -100,
      max: key === 'whiteLevel' ? 0 : 100,
      step: 1,
      read: (value) => (value.parametricCurve ?? DEFAULT_PARAMETRIC_CURVE)[channel][key],
      write: (value, n) => withParametricSettings(value, channel, { [key]: n }),
    }))
    .map(enabled('curves'));
}

function Curves({ toolbar, draft, setDraft, setDragging, setParameters }: ToolProps) {
  const { t } = useTranslation();
  const [channel, select] = useState(ActiveChannel.Luma);
  const [index, setIndex] = useState(0);
  const points = draft.curves[channel];
  const parametric = draft.curveMode === 'parametric';
  const settings = (draft.parametricCurve ?? DEFAULT_PARAMETRIC_CURVE)[channel];
  const point = points[index];
  const drag = useRef<{ start: Coord; origin: Coord; index: number } | null>(null);
  const color = channel === ActiveChannel.Luma ? 'var(--color-accent)' : CHANNEL_COLORS[channel];
  function choose(next: Adjustments, target: ActiveChannel) {
    select(target);
    setIndex(0);
    setParameters(controls(next, target));
  }
  function update(next: Adjustments) {
    setDraft(activate(next, 'curves'));
  }
  function replace(next: Coord[]) {
    update({ ...draft, curves: { ...draft.curves, [channel]: next } });
  }
  function move(i: number, x: number, y: number) {
    if (parametric) {
      const low = i === 0 ? 10 : settings[splits[i - 1]] + 10;
      const high = i === 2 ? 90 : settings[splits[i + 1]] - 10;
      update(withParametricSettings(draft, channel, { [splits[i]]: Math.min(high, Math.max(low, Math.round(x))) }));
    } else {
      const low = i === 0 ? 0 : points[i - 1].x + 0.01;
      const high = i === points.length - 1 ? 255 : points[i + 1].x - 0.01;
      const next = { x: Math.min(high, Math.max(low, x)), y: Math.min(255, Math.max(0, y)) };
      replace(points.map((p, j) => (j === i ? next : p)));
    }
  }
  function location(e: PointerEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * (parametric ? 100 : 255),
      y: ((rect.bottom - e.clientY) / rect.height) * 255,
    };
  }
  function start(e: PointerEvent<SVGSVGElement>) {
    if (!e.isPrimary) return;
    const pos = location(e);
    const handles = parametric ? splits.map((key) => ({ x: settings[key], y: pos.y })) : points;
    const distance = (p: Coord) => Math.hypot(pos.x - p.x, pos.y - p.y);
    let i = handles.reduce((best, p, j) => (distance(p) < distance(handles[best]) ? j : best), 0);
    let origin = handles[i];
    if (!parametric && distance(origin) > 22) {
      if (points.some((p) => Math.abs(p.x - pos.x) < 1)) return;
      const next = [...points, pos].sort((a, b) => a.x - b.x);
      i = next.indexOf(pos);
      origin = pos;
      replace(next);
    }
    setIndex(i);
    drag.current = { start: pos, index: i, origin };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  }
  function stop(e: PointerEvent<SVGSVGElement>) {
    if (!e.isPrimary) return;
    drag.current = null;
    setDragging(false);
  }
  const reset = (
    <button
      className="icon-button"
      aria-label={t('adjustments.basic.reset')}
      onClick={() => {
        setIndex(0);
        if (parametric) update(withParametricSettings(draft, channel, DEFAULT_PARAMETRIC_CURVE_SETTINGS));
        else replace(getDefaultCurves()[channel]);
      }}
    >
      <RotateCcw size={18} />
    </button>
  );
  return (
    <>
      {toolbar &&
        createPortal(
          <>
            <select
              aria-label={t('modals.copyPaste.groups.curves')}
              className="min-w-touch max-w-40 shrink rounded-control bg-control px-2 text-sm"
              value={parametric ? 'parametric' : 'point'}
              onChange={(event) => {
                const next = withCurveMode(draft, event.target.value === 'point' ? 'point' : 'parametric');
                choose(next, channel);
                update(next);
              }}
            >
              <option value="point">{t('adjustments.curves.pointCurve')}</option>
              <option value="parametric">{t('adjustments.curves.parametricCurve')}</option>
            </select>
            <select
              aria-label={t('adjustments.curves.channelTitle', {
                channel: t(`adjustments.curves.channels.${channel}`),
              })}
              className="min-w-touch max-w-28 rounded-control bg-control px-2 text-sm"
              style={{ color }}
              value={channel}
              onChange={(event) => choose(draft, event.target.value as ActiveChannel)}
            >
              {(Object.keys(CHANNEL_COLORS) as ActiveChannel[]).map((key) => (
                <option key={key} value={key}>
                  {t(`adjustments.curves.channels.${key}`)}
                </option>
              ))}
            </select>
            {parametric && reset}
          </>,
          toolbar,
        )}
      <div className="editor-surface">
        <svg
          viewBox="0 0 255 255"
          className="editor-instrument overflow-visible bg-control"
          onPointerDown={start}
          onLostPointerCapture={stop}
          onPointerMove={(e) => {
            if (!drag.current || !e.isPrimary) return;
            const pos = location(e);
            const { start, origin, index } = drag.current;
            move(index, origin.x + (pos.x - start.x), origin.y + (pos.y - start.y));
          }}
        >
          <path d="M0 255L255 0M0 64H255M0 128H255M0 192H255M64 0V255M128 0V255M192 0V255" stroke="#52525b" />
          <path d={getCurvePath(points)} stroke={color} fill="none" strokeWidth="3" />
          {parametric
            ? splits.map((key, i) => (
                <line
                  key={key}
                  x1={settings[key] * 2.55}
                  y1={0}
                  x2={settings[key] * 2.55}
                  y2={255}
                  stroke={i === index ? color : 'white'}
                  strokeWidth={i === index ? 5 : 2}
                />
              ))
            : points.map((p, i) => (
                <circle
                  key={i}
                  cx={p.x}
                  cy={255 - p.y}
                  r={i === index ? 10 : 7}
                  fill={i === index ? color : 'white'}
                  stroke="#18181b"
                  strokeWidth={2}
                />
              ))}
        </svg>
      </div>
      <div className="editor-visual-side curve-actions">
        {(parametric ? (['x'] as const) : (['x', 'y'] as const)).map((axis) => (
          <div key={axis} className="flex min-w-0 items-center justify-between" dir="ltr">
            {[-1, 1].map((delta) => (
              <button
                key={delta}
                className="icon-button bg-white/5 [&:nth-child(2)]:order-last"
                aria-label={axis + (delta === 1 ? '+' : '−')}
                onClick={() =>
                  move(
                    index,
                    parametric ? settings[splits[index]] + delta : point.x + (axis === 'x' ? delta : 0),
                    (point?.y ?? 0) + (axis === 'y' ? delta : 0),
                  )
                }
              >
                {delta === 1 ? <Plus size={16} /> : <Minus size={16} />}
              </button>
            ))}
            <output className="text-center text-sm tabular-nums">
              {parametric ? Math.round(settings[splits[index]]) + '%' : axis + ' ' + Math.round(point[axis])}
            </output>
          </div>
        ))}
        {!parametric && (
          <div className="flex justify-around">
            {reset}

            <button
              className="icon-button"
              aria-label={t('settings.data.delete')}
              disabled={points.length <= 2}
              onClick={() => {
                setIndex(0);
                replace(points.filter((_, i) => i !== index));
              }}
            >
              <Trash2 size={18} />
            </button>
          </div>
        )}
      </div>
    </>
  );
}

export const curveTool: MobileTool = {
  label: 'modals.copyPaste.groups.curves',
  Icon: Spline,
  Panel: Curves,
  visual: true,
  parameters: (_, a) => controls(a, ActiveChannel.Luma),
};
