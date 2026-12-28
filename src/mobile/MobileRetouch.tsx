import { mobileError } from './MobileDiagnostics';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { Blend, Eye, EyeOff, Plus, Stamp, Trash2 } from 'lucide-react';
import { v4 as uuid } from 'uuid';
import {
  AI_DIRECT_PATCH_TYPES,
  AI_TOUCH_UP_TYPES,
  AI_GENERATIVE_CREATION_TYPES,
} from '@rapidraw/components/panel/right/Masks';
import { useSettingsStore } from '@rapidraw/store/useSettingsStore';
import { Mask, SubMaskMode, type SubMask } from '@rapidraw/types/masks';
import { Invokes } from '@rapidraw/types/invokes';
import { INITIAL_MASK_CONTAINER, isStampPatch, type AiPatch } from '@rapidraw/utils/adjustments';
import { forgetSentPatches } from '@rapidraw/utils/backendPayload';
import { formatMaskTypeName, getSubMaskName } from '@rapidraw/utils/maskNames';
import { newPatchName, isAiSubMask } from '@rapidraw/utils/maskUtils';
import { MobileAiMask } from './MobileAiMask';
import { button, row, ManualComponent, maskBounds, MaskOverlay, MaskSlider, newComponent } from './MobileMasks';
import { ModelDownload, useModel } from './MobileModels';
import type { MobileTool, ToolProps } from './MobileTools';

const directTypes = [...AI_DIRECT_PATCH_TYPES, ...AI_TOUCH_UP_TYPES];

function Inpaint({ generate, refresh }: { generate: () => void; refresh: () => void }) {
  const { t } = useTranslation();
  const model = useModel('lama');
  if (model.missing)
    return (
      <>
        <p role="alert" className="text-sm text-accent">
          {model.missing}
        </p>
        <ModelDownload
          model="lama"
          refresh={() => {
            model.refresh();
            refresh();
          }}
        />
      </>
    );
  return (
    <button className={button} disabled={!model.ready} onClick={generate}>
      {t('editor.ai.settings.inpaintSelectionButton')}
    </button>
  );
}

function Retouch(props: ToolProps) {
  const { draft, setDraft, setPending, stage } = props;
  const { t } = useTranslation();
  const free = useSettingsStore((s) => s.appSettings?.aiProvider === 'ai-free');
  const connector = useSettingsStore((s) =>
    s.appSettings?.aiProvider === 'ai-connector' ? s.appSettings.aiConnectorAddress : undefined,
  );
  const defaultMode = useSettingsStore((s) => s.appSettings?.aiInpaintMode);
  const [generative, setGenerative] = useState(defaultMode === 'generative');
  const useConnector = !!connector && generative;
  const [selected, select] = useState<string>();
  const [part, setPart] = useState<string>();
  const [adding, setAdding] = useState<'patch' | 'part'>();
  const [overlay, setOverlay] = useState(false);
  const [error, setError] = useState<string>();
  const task = useRef<string | null>(null);
  useLayoutEffect(
    () => () => {
      if (task.current) void invoke(Invokes.CancelAiTask, { taskId: task.current }).catch(() => {});
      task.current = null;
    },
    [],
  );
  const patches = draft.aiPatches;
  const patch = patches.find((p) => p.id === selected) ?? patches.at(-1);
  const component = patch?.subMasks.find((sm) => sm.id === part) ?? patch?.subMasks[0];
  const stamp = patch && isStampPatch(patch);
  const direct = directTypes.some((item) => item.type === component?.type);
  function focus(id?: string, subId?: string) {
    select(id);
    setPart(subId);
    setAdding(undefined);
    setOverlay(false);
    setError(undefined);
  }
  function edit(changes: Partial<AiPatch>) {
    setDraft({ ...draft, aiPatches: patches.map((p) => (p === patch ? { ...p, ...changes } : p)) });
  }
  function replace(next: SubMask) {
    return (patch?.subMasks ?? []).map((sm) => (sm === component ? next : sm));
  }
  function update(changes: Partial<SubMask>) {
    if (!component) return;
    edit({ subMasks: replace({ ...component, ...changes }) });
    if (!direct) setOverlay(true);
  }
  function add(type: Mask) {
    const sm = newComponent(type, props);
    const live = directTypes.some((item) => item.type === type);
    if (live) sm.parameters.lines = [];
    if (type === Mask.Liquify) sm.parameters.pressure = 40;
    if (type === Mask.Retouch) sm.parameters.intensity = 40;
    if (isAiSubMask(sm)) sm.parameters.grow = 50;
    if (type === Mask.Pen || type === Mask.Radial || type === Mask.Rectangle) sm.parameters.feather = 0;
    if (adding === 'part' && patch) {
      edit({ subMasks: [...patch.subMasks, sm] });
      focus(patch.id, sm.id);
    } else {
      const next: AiPatch = {
        id: uuid(),
        name: newPatchName(patches, type),
        visible: true,
        invert: false,
        isLoading: false,
        prompt: '',
        patchData: null,
        subMasks: [sm],
      };
      setDraft({ ...draft, aiPatches: [...patches, next] });
      focus(next.id, sm.id);
    }
    setOverlay(!live);
  }
  async function run(sm?: SubMask, sourceVariant = 0) {
    if (!patch || task.current) return;
    const taskId = uuid();
    task.current = taskId;
    setError(undefined);
    setPending(true);
    try {
      if (sm) {
        const [sourceX, sourceY] = await invoke<[number, number]>(Invokes.FindCloneSource, {
          patchDefinition: { ...patch, subMasks: replace(sm) },
          currentAdjustments: draft,
          sourceVariant,
        });
        if (task.current === taskId) update({ parameters: { ...sm.parameters, sourceX, sourceY, sourceVariant } });
      } else {
        const result = await invoke<string>(Invokes.InvokeGenerativeReplaseWithMaskDef, {
          path: props.path,
          patchDefinition: patch,
          currentAdjustments: draft,
          mode: useConnector ? 'generative' : 'fast',
          token: null,
          taskId,
        });
        if (task.current !== taskId) return;
        forgetSentPatches();
        const id = patch.patchData ? patch.id : uuid();
        edit({ id, patchData: JSON.parse(result) });
        select(id);
        setOverlay(false);
      }
    } catch (e) {
      if (task.current === taskId) {
        if (sm && sm.parameters.sourceX === undefined) update(sm);
        setError(mobileError(e));
      }
    } finally {
      if (task.current === taskId) {
        task.current = null;
        setPending(false);
      }
    }
  }
  const types = [...(adding === 'part' ? [] : directTypes), ...(free ? [] : AI_GENERATIVE_CREATION_TYPES)];
  return (
    <div className="space-y-1 px-3 py-2 text-zinc-100">
      {patch && (
        <div className={row}>
          <select
            className="min-h-touch min-w-0 grow basis-32 rounded-control bg-control px-2"
            aria-label={t('editor.ai.editsTitle')}
            value={patch.id}
            onChange={(e) => focus(e.target.value)}
          >
            {patches.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            className={button}
            aria-label={t('editor.ai.addNewEdit')}
            aria-pressed={adding === 'patch'}
            onClick={() => setAdding(adding === 'patch' ? undefined : 'patch')}
          >
            <Plus />
          </button>
          {!direct && (
            <button
              className={button}
              aria-label={t('settings.keybinds.actions.toggle_mask_overlay')}
              aria-pressed={overlay}
              onClick={() => setOverlay(!overlay)}
            >
              <Blend />
            </button>
          )}
          <button
            className={button}
            aria-label={t(patch.visible ? 'editor.ai.actions.hideEdit' : 'editor.ai.actions.showEdit')}
            onClick={() => edit({ visible: !patch.visible })}
          >
            {patch.visible ? <Eye /> : <EyeOff />}
          </button>
          <button
            className={button}
            aria-label={t('editor.ai.actions.deleteEdit')}
            onClick={() => {
              setDraft({ ...draft, aiPatches: patches.filter((p) => p !== patch) });
              focus();
            }}
          >
            <Trash2 />
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-error [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
      {adding || !patch ? (
        <div className="grid grid-cols-3 gap-1 [overflow-wrap:anywhere]">
          {types.map(({ type, icon: Icon }) => (
            <button
              key={type}
              className="flex min-h-14 flex-col items-center justify-center gap-1 rounded-control bg-white/10 p-1 text-xs"
              onClick={() => add(type)}
            >
              <Icon size={20} />
              {formatMaskTypeName(type)}
            </button>
          ))}
        </div>
      ) : (
        <>
          {stamp && (
            <div className={row}>
              {AI_DIRECT_PATCH_TYPES.map(({ type }) => (
                <button
                  key={type}
                  className={button}
                  aria-pressed={component?.type === type}
                  onClick={() => {
                    if (!component || type === component.type) return;
                    const count = Number(/(\d+)\s*$/.exec(patch.name)?.[1]);
                    const old = component.type === Mask.Heal ? 'editor.ai.patches.heal' : 'editor.ai.patches.clone';
                    const name =
                      count && patch.name === t(old, { count })
                        ? t(type === Mask.Heal ? 'editor.ai.patches.heal' : 'editor.ai.patches.clone', { count })
                        : patch.name;
                    edit({ name, subMasks: replace({ ...component, type, name: formatMaskTypeName(type) }) });
                  }}
                >
                  {formatMaskTypeName(type)}
                </button>
              ))}
            </div>
          )}
          {!direct && (
            <>
              {stage &&
                overlay &&
                patch.visible &&
                createPortal(
                  <MaskOverlay
                    draft={draft}
                    mask={{ ...INITIAL_MASK_CONTAINER, ...patch }}
                    bounds={maskBounds(props)}
                  />,
                  stage,
                )}
              <div className={row}>
                {!free && (
                  <button
                    className={button}
                    aria-label={t('editor.ai.actions.addNewComponent')}
                    onClick={() => setAdding('part')}
                  >
                    <Plus />
                  </button>
                )}
                {patch.subMasks.map((sm, i) => (
                  <button
                    key={sm.id}
                    className={button}
                    aria-pressed={sm === component}
                    onClick={() => {
                      focus(patch.id, sm.id);
                      setOverlay(true);
                    }}
                  >
                    {i + 1} · {getSubMaskName(sm)}
                  </button>
                ))}
              </div>
              {connector && (
                <div className={row}>
                  <button className={button} aria-pressed={!generative} onClick={() => setGenerative(false)}>
                    {t('editor.ai.settings.inpaintFast')}
                  </button>
                  <button className={button} aria-pressed={generative} onClick={() => setGenerative(true)}>
                    {t('editor.ai.settings.inpaintGenerative')}
                  </button>
                </div>
              )}
              {useConnector ? (
                <>
                  <input
                    className="min-h-touch w-full rounded-control bg-white/10 px-3"
                    placeholder={t('editor.ai.settings.placeholder')}
                    value={patch.prompt}
                    onChange={(event) => edit({ prompt: event.target.value })}
                  />
                  <button className={button} onClick={() => void run()}>
                    {t('editor.ai.settings.generateWithAiButton')} · {connector}
                  </button>
                </>
              ) : (
                !free && <Inpaint generate={() => void run()} refresh={props.refreshResources} />
              )}
            </>
          )}
          {component && (
            <>
              {isAiSubMask(component) ? (
                !free && <MobileAiMask {...props} key={component.id} component={component} update={update} inpaint />
              ) : (
                <ManualComponent
                  key={component.id}
                  {...props}
                  component={component}
                  update={update}
                  findSource={stamp ? run : undefined}
                  inpaint={!direct}
                />
              )}
              {component.type !== Mask.Liquify && (
                <MaskSlider
                  label={t('editor.masks.settings.opacity')}
                  value={component.opacity ?? 100}
                  change={(opacity) => update({ opacity })}
                  setDragging={props.setDragging}
                />
              )}
              {!direct && (
                <div className={row}>
                  <button
                    className={button}
                    aria-pressed={component.invert}
                    onClick={() => update({ invert: !component.invert })}
                  >
                    {t('editor.masks.settings.invertComponent')}
                  </button>
                  {patch.subMasks.length > 1 && (
                    <>
                      <button
                        className={button}
                        aria-label={t('editor.ai.actions.deleteComponent')}
                        onClick={() => {
                          edit({ subMasks: patch.subMasks.filter((sm) => sm !== component) });
                          setPart(undefined);
                        }}
                      >
                        <Trash2 />
                      </button>
                      {(
                        [
                          [SubMaskMode.Additive, 'editor.ai.actions.switchToAdd'],
                          [SubMaskMode.Subtractive, 'editor.ai.actions.switchToSubtract'],
                          [SubMaskMode.Intersect, 'editor.ai.actions.switchToIntersect'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          className={button}
                          aria-pressed={component.mode === mode}
                          onClick={() => update({ mode })}
                        >
                          {t(label)}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

export const retouchTool: MobileTool = { label: 'masks.types.retouch', Icon: Stamp, Panel: Retouch };
