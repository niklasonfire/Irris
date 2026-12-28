import { mobileError } from './MobileDiagnostics';
import { invoke } from '@tauri-apps/api/core';
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { v4 as uuid } from 'uuid';
import { DepthRangePicker } from '@rapidraw/components/adjustments/DepthRangePicker';
import { FACE_PARTS } from '@rapidraw/components/panel/right/Masks';
import { Invokes } from '@rapidraw/types/invokes';
import { Mask } from '@rapidraw/types/masks';
import { forgetSentPatches } from '@rapidraw/utils/backendPayload';
import { geometryAnchor, unretouched, type SubjectBox } from '@rapidraw/utils/maskUtils';
import { MaskSlider, maskBounds, type ComponentProps } from './MobileMasks';
import { ModelDownload, useModel } from './MobileModels';

export function MobileAiMask(props: ComponentProps & { inpaint?: boolean }) {
  const { component, update, path, draft, setPending, stage, startStroke, setDragging } = props;
  const { type, parameters: p = {} } = component;
  const { t } = useTranslation();
  const model = useModel(type);
  const [prompt, setPrompt] = useState<string>(p.prompt ?? '');
  const [parts, setParts] = useState<string[]>(p.parts ?? ['faceSkin']);
  const [box, setBox] = useState<SubjectBox>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const task = useRef<string | null>(null);
  const bounds = maskBounds(props);
  const text = type === Mask.AiText,
    face = type === Mask.AiFace,
    subject = type === Mask.AiSubject,
    depth = type === Mask.AiDepth;
  useLayoutEffect(
    () => () => {
      if (task.current) void invoke(Invokes.CancelAiTask, { taskId: task.current }).catch(() => {});
      task.current = null;
    },
    [],
  );
  function patch(changes: Record<string, unknown>) {
    update({ parameters: { ...p, ...changes } });
  }
  async function generate(selection?: SubjectBox) {
    if (task.current || !model.ready) return;
    const taskId = uuid();
    task.current = taskId;
    setError(undefined);
    setBusy(true);
    setPending(true);
    try {
      const result = await invoke<Record<string, unknown>>('generate_' + type.replace('-', '_') + '_mask', {
        taskId,
        path,
        jsAdjustments: unretouched(draft),
        flipHorizontal: draft.flipHorizontal,
        flipVertical: draft.flipVertical,
        rotation: draft.rotation,
        orientationSteps: draft.orientationSteps,
        ...(selection && {
          skipRefinement: props.inpaint,
          startPoint: selection.slice(0, 2),
          endPoint: selection.slice(2),
        }),
        ...(text && { prompt: prompt.trim() }),
        ...(face && { parts }),
        ...(depth && {
          minDepth: p.minDepth ?? 0,
          maxDepth: p.maxDepth ?? 100,
          minFade: p.minFade ?? 15,
          maxFade: p.maxFade ?? 15,
          feather: p.feather ?? 10,
        }),
      });
      if (task.current !== taskId) return;
      if (result.noResult || !result.maskDataBase64) throw new Error(String(result.noResult ?? ''));
      const parameters = { ...p, ...result, anchor: geometryAnchor(draft) };
      delete parameters.mask_data_base64;
      delete parameters.sourceWarp;
      forgetSentPatches();
      update({ parameters });
    } catch (e) {
      if (task.current === taskId) setError(mobileError(e));
    } finally {
      if (task.current === taskId) {
        task.current = null;
        setBusy(false);
        setPending(false);
      }
    }
  }
  function start(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (v: number) => bounds.x + Math.max(0, Math.min(1, (v - rect.left) / rect.width)) * bounds.width;
    const y = (v: number) => bounds.y + Math.max(0, Math.min(1, (v - rect.top) / rect.height)) * bounds.height;
    const sx = event.clientX,
      sy = event.clientY;
    startStroke(event, (ex, ey, phase) => {
      const selection: SubjectBox = [x(sx), y(sy), x(ex), y(ey)];
      if (phase === 'move') return setBox(selection);
      setBox(undefined);
      if (phase === 'finish')
        void generate(Math.hypot(sx - ex, sy - ey) < 5 ? [x(sx), y(sy), x(sx), y(sy)] : selection);
    });
  }
  return (
    <>
      {subject &&
        model.ready &&
        stage &&
        createPortal(
          <svg
            className="absolute inset-0 h-full w-full"
            viewBox={[bounds.x, bounds.y, bounds.width, bounds.height].join(' ')}
            preserveAspectRatio="none"
            onPointerDown={start}
          >
            {box && (
              <rect
                x={Math.min(box[0], box[2])}
                y={Math.min(box[1], box[3])}
                width={Math.abs(box[2] - box[0])}
                height={Math.abs(box[3] - box[1])}
                fill="none"
                stroke="white"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>,
          stage,
        )}
      {text && (
        <input
          className="h-11 w-full rounded-xl bg-white/10 px-3"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={t('editor.masks.settings.textPromptPlaceholder')}
        />
      )}
      {face && (
        <div className="flex gap-2 overflow-x-auto">
          {FACE_PARTS.map((part) => (
            <button
              key={part}
              className="min-h-11 shrink-0 rounded-xl bg-white/10 px-3 text-sm aria-pressed:bg-amber-300 aria-pressed:text-black"
              aria-pressed={parts.includes(part)}
              onClick={() => setParts(FACE_PARTS.filter((k) => (k === part ? !parts.includes(k) : parts.includes(k))))}
            >
              {t(`editor.masks.settings.faceParts.${part}`)}
            </button>
          ))}
        </div>
      )}
      {model.missing && (
        <div className="flex flex-wrap items-center gap-1 text-sm text-amber-200">
          <span>
            {t('video.mediaPool.missing')} · {model.missing}
          </span>
          <ModelDownload
            model={type}
            refresh={() => {
              model.refresh();
              props.refreshResources();
            }}
          />
        </div>
      )}
      {busy ? (
        <p role="status">{t('editor.ai.settings.generating')}</p>
      ) : (
        model.ready &&
        !subject && (
          <button
            className="min-h-11 w-full rounded-xl bg-amber-300/10 px-3 text-sm text-amber-200 disabled:opacity-40"
            disabled={(text && !prompt.trim()) || (face && !parts.length)}
            onClick={() => generate()}
          >
            {t('editor.masks.settings.generateTextMask')}
          </button>
        )
      )}
      {error !== undefined && (
        <p role="alert" className="text-sm text-red-200 [overflow-wrap:anywhere]">
          {t('video.toasts.aiMasksFailed')} {error}
        </p>
      )}
      {(p.maskDataBase64 || p.mask_data_base64) && (
        <>
          {depth ? (
            <DepthRangePicker
              minDepth={100 - (p.maxDepth ?? 100)}
              maxDepth={100 - (p.minDepth ?? 0)}
              minFade={p.maxFade ?? 15}
              maxFade={p.minFade ?? 15}
              defaultMaxDepth={80}
              onDragStateChange={setDragging}
              onChange={(v) =>
                patch({
                  minDepth: 100 - v.maxDepth,
                  maxDepth: 100 - v.minDepth,
                  minFade: v.maxFade,
                  maxFade: v.minFade,
                })
              }
            />
          ) : (
            <MaskSlider
              label={t('editor.masks.params.grow')}
              value={p.grow ?? 0}
              min={-100}
              change={(grow) => patch({ grow })}
              setDragging={setDragging}
            />
          )}
          <MaskSlider
            label={t('editor.masks.params.feather')}
            value={p.feather ?? 0}
            change={(feather) => patch({ feather })}
            setDragging={setDragging}
          />
        </>
      )}
    </>
  );
}
