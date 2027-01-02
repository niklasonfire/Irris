import { rememberEdit, type EditSource } from './recentEdits';
import { ToolGrid, ToolOrder, ToolShortcuts, useToolOrder } from './MobileToolOrder';
import {
  digits,
  fitPreview,
  fitView,
  limitPreviewPan,
  parseValue,
  setPreviewAspect,
  steppedValue,
} from './editorPreview';
import Waveform from '@rapidraw/components/panel/editor/Waveform';
import { subscribeAnalytics } from '../utils/analytics';
import LoadingImage from './LoadingImage';
import { loadingAnimation } from './DisplaySettings';
import type { OpenProgress } from './ImmichViewer';
import LoadingStatus from './LoadingStatus';
import MobileHistory from './MobileHistory';
import { useSettingsStore } from '@rapidraw/store/useSettingsStore';
import { ResourceAlert, useResources } from './MobileResources';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  LockKeyhole,
  ChartNoAxesCombined,
  ArrowLeft,
  ArrowDownUp,
  Check,
  ChevronsUpDown,
  Columns2,
  CircleHelp,
  SlidersHorizontal,
  RotateCcw,
  History,
  LayoutGrid,
  LoaderCircle,
  Redo2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Invokes } from '@rapidraw/types/invokes';
import type { PersistedHistoryStep } from '@rapidraw/types/editor';
import {
  useEditorStore,
  MAX_HISTORY,
  ORIGIN_STEP,
  persistedLabel,
  syncedHistory,
} from '@rapidraw/store/useEditorStore';
import { getOriginalAdjustments, type Adjustments } from '@rapidraw/utils/adjustments';
import {
  clearSessionCaches,
  forgetSentPatches,
  loadImage,
  prepareAdjustmentsPayload,
} from '@rapidraw/utils/backendPayload';
import { adjustmentsFromMetadata } from '@rapidraw/utils/developDefaults';
import { errorCause, errorText } from '@rapidraw/utils/errors';
import { isSameValue } from '@rapidraw/utils/editHistory';
import { calculateTargetResolution } from '@rapidraw/utils/previewResolution';
import MobileExport, { type OutputActions } from './MobileExport';
import {
  exposureTool,
  AutoLight,
  LightHistory,
  looks,
  useDetailPreview,
  type MobileTool,
  type MobileImage,
  type Parameter,
  type Stroke,
} from './MobileTools';

interface MobileEditorProps extends OutputActions {
  path?: string;
  remote?: EditSource;
  devicePath?: string;
  startup?: { filename: string; progress?: OpenProgress; choosing: boolean };
  onCopyCreated?: (path: string) => void;
  preview?: string;
  onClose: () => void;
  onPersist?: () => Promise<void>;
}

interface Step {
  id?: string;
  label: string;
  state?: Adjustments;
}

interface Session {
  image: MobileImage;
  steps: Step[];
}

function failureDetail(error: unknown) {
  const message = errorText(error);
  const cause = errorCause(message);
  if (cause) return cause;
  if (/wgpu adapter/i.test(message)) return 'GPU-ADAPTER';
  if (/device (was )?lost/i.test(message)) return 'GPU-DEVICE';
  if (/texture limit/i.test(message)) return 'GPU-LIMIT';
  if (/readback|mapped GPU buffer|GPU map|async map a buffer/i.test(message)) return 'GPU-READBACK';
  if (/validation error/i.test(message)) return 'GPU-VALIDATION';
  if (/failed to encode preview/i.test(message)) return 'JPEG';
  if (/preview rendering panicked/i.test(message)) return 'GPU-PANIC';
  if (/no original image loaded/i.test(message)) return 'RR-SOURCE';
  if (/worker/i.test(message)) return 'WORKER';
  if (/invalid args|missing required key|command .* not found/i.test(message)) return 'IPC';
  if (/unsupported/i.test(message)) return 'FORMAT';
  if (/structuredClone/i.test(message)) return 'WEBVIEW';
  return '';
}

interface PreviewRequest {
  analytics: boolean;
  adjustments: Adjustments;
  interactive: boolean;
  original: boolean;
  resolution: number;
}

async function render({ analytics, adjustments, interactive, original, resolution }: PreviewRequest) {
  const { payload, markSent } = prepareAdjustmentsPayload(original ? getOriginalAdjustments(adjustments) : adjustments);
  const buffer = await invoke<ArrayBuffer>(Invokes.ApplyAdjustments, {
    jsAdjustments: payload,
    original,
    isInteractive: interactive,
    targetResolution: resolution,
    requestAnalytics: analytics,
    computeWaveform: analytics,
  });
  markSent();
  return new Blob([interactive ? buffer.slice(24) : buffer], { type: 'image/jpeg' });
}

function usePreview(
  adjustments: Adjustments,
  interactive: boolean,
  original: boolean,
  resolution: number,
  image: MobileImage,
  path: string,
  analytics: boolean,
) {
  const [frame, setFrame] = useState<PreviewRequest & { url: string; blob: Blob }>();
  const [before, setBefore] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const latest = useRef<PreviewRequest | null>(null);
  const busy = useRef(false);
  useEffect(() => {
    if (!resolution) return;
    latest.current = {
      adjustments,
      interactive,
      original,
      resolution,
      analytics: analytics && !interactive && !original,
    };
    async function update() {
      if (busy.current) return;
      busy.current = true;
      while (latest.current) {
        const job: PreviewRequest = latest.current;
        try {
          const blob = await render(job);
          if (latest.current === job || (job.interactive && latest.current?.interactive)) {
            if (job.original) setBefore(URL.createObjectURL(blob));
            else setFrame({ ...job, blob, url: URL.createObjectURL(blob) });
            setFailed(undefined);
          }
        } catch (error) {
          const code = failureDetail(error) || 'RR-PREVIEW';
          const format = path
            .match(/\.(jpe?g|hei[cf]|tiff?|png|webp|avif|jxl|dng|cr[23]|arw|raf|nef|rw2|orf)$/i)?.[1]
            ?.toUpperCase();
          const detail = `${code} · ${format ?? (image.is_raw ? 'RAW' : 'RGB')} ${image.width}×${image.height} · preview=${job.resolution} interactive=${job.interactive} original=${job.original}\n${errorText(error)}`;
          void invoke('mobile_render_error', { detail }).catch(() => undefined);
          if (latest.current === job) setFailed(code);
        }
        if (latest.current === job) break;
      }
      busy.current = false;
    }
    if (!original) setBefore(undefined);
    void update();
    return () => {
      latest.current = null;
    };
  }, [adjustments, interactive, original, resolution, image, path, analytics]);
  useEffect(
    () => () => {
      if (frame) URL.revokeObjectURL(frame.url);
    },
    [frame],
  );
  useEffect(
    () => () => {
      if (before) URL.revokeObjectURL(before);
    },
    [before],
  );
  return { frame, before, failed };
}

const iconButton = 'icon-button';
const badge = 'rounded-control bg-sheet/90 px-4 py-2';
const alertStyle = 'absolute bottom-3 mx-4 rounded-control bg-sheet/95 p-3 text-center text-error';

export default function MobileEditor(props: MobileEditorProps) {
  const { path, preview, onClose, startup } = props;
  const progress = startup?.progress;
  const percent = progress?.phase === 'download' ? progress.percent : undefined;
  const toolbox = useToolbox();
  const [rendered, setRendered] = useState(false);
  const opening = !!startup && !rendered;
  const { t } = useTranslation();
  const [session, setSession] = useState<Session>();
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (!path) return;
    let active = true;
    let stage = t('settings.processing.imageCache');
    async function open(path: string) {
      await clearSessionCaches();
      if (!active) return;
      stage = t('editor.metadata.title');
      const metadata = await invoke<{ adjustments: unknown }>(Invokes.LoadMetadata, { path, reconcile: true });
      if (!active) return;
      stage = t('modals.collage.original');
      const image = await loadImage<MobileImage>(path);
      if (!active) return;
      if (image.is_embedded_preview) {
        setFailed(t('settings.processing.rawDecoding') + ' · ' + t('export.watermark.unreadable'));
        return;
      }
      stage = t('editor.adjustments.title');
      const base = adjustmentsFromMetadata(metadata.adjustments);
      stage = t('editor.toolbar.history');
      const history = await invoke<PersistedHistoryStep[]>(Invokes.HistoryList, { path });
      if (!active) return;
      const steps: Step[] = [
        { id: ORIGIN_STEP, label: t('editor.history.initial') },
        ...history.map((step) => ({ id: step.id, label: persistedLabel(step) })),
      ];
      steps[steps.length - 1].state = base;
      setSession({ image, steps });
    }
    void open(path).catch((error) => {
      if (active) {
        const detail = [stage, failureDetail(error)].filter(Boolean).join(' · ');
        setFailed(detail);
        void invoke('mobile_render_error', { detail: `OPEN · ${detail}\n${errorText(error)}` }).catch(() => undefined);
      }
    });
    return () => {
      active = false;
    };
  }, [path, t]);
  useLayoutEffect(() => {
    if (session && !opening) return;
    function back(event: Event) {
      if (event.defaultPrevented) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (toolbox.dialog) toolbox.cancel();
      else if (toolbox.selected) toolbox.clear();
      else onClose();
    }
    window.addEventListener('mobile-back', back);
    return () => window.removeEventListener('mobile-back', back);
  }, [session, opening, onClose, toolbox]);
  return (
    <div
      role="dialog"
      aria-modal="true"
      inert={startup?.choosing}
      aria-label={t('contextMenus.editor.editImage')}
      className="photo-screen z-20 flex select-none"
    >
      {opening && (
        <OpeningEditor
          toolbox={toolbox}
          preparing={!!path || progress?.phase === 'preparing' || percent === 100}
          filename={startup.filename}
          preview={preview}
          progress={percent}
          onClose={onClose}
          failed={failed}
        />
      )}
      {session && path && (
        <Studio
          {...props}
          path={path}
          session={session}
          toolbox={toolbox}
          opening={opening}
          onRendered={() => setRendered(true)}
          onFailure={setFailed}
        />
      )}
      {toolbox.dialog}
      {!session && !opening && (
        <>
          <div className="viewer-header">
            <button className={iconButton} aria-label={t('modals.confirm.cancel')} onClick={onClose}>
              <X />
            </button>
          </div>
          <div className="viewer-area editor-loading">
            {preview && (
              <img
                className="viewer-image"
                src={preview}
                alt=""
                onLoad={({ currentTarget }) => setPreviewAspect(currentTarget)}
              />
            )}
            {!failed && (
              <LoaderCircle className="absolute inset-0 m-auto animate-spin rounded-full bg-black/60 p-2" size={44} />
            )}
          </div>
          {failed && (
            <p role="alert" className={alertStyle}>
              {t('mobile.openFailed')} · {failed}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function EditorSheet({
  title,
  tools,
  saving,
  cancel,
  actions,
  children,
}: {
  title: string;
  tools?: boolean;
  saving: boolean;
  cancel: () => void;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="sheet-backdrop absolute"
      onClick={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <section
        role="dialog"
        aria-label={title}
        aria-modal="true"
        className={'sheet-panel' + (tools ? ' editor-toolbox' : '')}
      >
        <header className="flex items-center justify-between gap-2 font-medium">
          <h2 className="me-auto [overflow-wrap:anywhere]">{title}</h2>
          {actions}
          {saving ? (
            <LoaderCircle className="m-3 animate-spin" />
          ) : (
            <button className={iconButton} aria-label={t('modals.culling.close')} onClick={cancel}>
              <X />
            </button>
          )}
        </header>
        <div inert={saving} className={tools ? 'flex min-h-0 flex-col' : 'overflow-y-auto overscroll-contain'}>
          {children}
        </div>
      </section>
    </div>
  );
}

// Keep the picker mounted while the renderer takes over from the opening preview.
function useToolbox() {
  const { t } = useTranslation();
  const [order, setOrder] = useToolOrder();
  const aiDisabled = useSettingsStore((s) => s.appSettings?.aiProvider === 'ai-free');
  const titles = {
    tools: 'mobile.studio.tools',
    order: 'mobile.toolOrder.title',
    gestures: 'mobile.editor.gestures',
  } as const;
  const [sheet, setSheet] = useState<keyof typeof titles>();
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<MobileTool>();
  function openTool(next: MobileTool) {
    setSelected(next);
    setSheet(undefined);
  }
  function cancel() {
    if (!saving) setSheet(sheet === 'order' ? 'tools' : undefined);
  }
  return {
    selected,
    openTool,
    clear: () => setSelected(undefined),
    show: () => setSheet('tools'),
    help: () => setSheet('gestures'),
    cancel,
    shortcuts: order !== undefined && <ToolShortcuts order={order} aiDisabled={aiDisabled} openTool={openTool} />,
    dialog: sheet && (
      <EditorSheet
        key={sheet}
        title={t(titles[sheet])}
        tools={sheet === 'tools'}
        saving={saving}
        cancel={cancel}
        actions={
          <>
            {sheet === 'tools' && order && (
              <button className={iconButton} aria-label={t('mobile.toolOrder.title')} onClick={() => setSheet('order')}>
                <ArrowDownUp />
              </button>
            )}
            {sheet === 'order' && !saving && (
              <button className={iconButton} form="tool-order" aria-label={t('modals.confirm.confirm')}>
                <Check />
              </button>
            )}
          </>
        }
      >
        {sheet === 'gestures' && <p className="p-4">{t('mobile.editor.tips')}</p>}
        {sheet === 'tools' &&
          (order !== undefined ? (
            <ToolGrid order={order} aiDisabled={aiDisabled} openTool={openTool} />
          ) : (
            <LoaderCircle className="mx-auto animate-spin" />
          ))}
        {sheet === 'order' && order && (
          <ToolOrder
            order={order}
            aiDisabled={aiDisabled}
            setSaving={setSaving}
            onSave={(next) => {
              setOrder(next);
              setSheet('tools');
            }}
          />
        )}
      </EditorSheet>
    ),
  };
}

type Toolbox = ReturnType<typeof useToolbox>;

function OpeningEditor({
  toolbox,
  preparing,
  filename,
  preview,
  progress,
  onClose,
  failed,
}: Pick<MobileEditorProps, 'preview' | 'onClose'> & {
  filename: string;
  progress?: number | null;
  toolbox: Toolbox;
  preparing: boolean;
  failed?: string;
}) {
  const [mode] = useState(loadingAnimation);
  const { t } = useTranslation();
  const tool = toolbox.selected;
  const status = t('mobile.loadingTool');
  return (
    <div inert={!!toolbox.dialog} aria-hidden={!!toolbox.dialog} className="safe-area absolute inset-0 flex flex-col">
      <header className="screen-header gap-0">
        <button
          className={iconButton}
          aria-label={t(tool ? 'modals.culling.close' : 'modals.confirm.cancel')}
          onClick={onClose}
        >
          <ArrowLeft className="rtl:rotate-180" />
        </button>
        {tool ? (
          <h2 className="mx-2 flex-1 truncate">{t(tool === exposureTool ? 'mobile.editor.light' : tool.label)}</h2>
        ) : (
          <span className="mx-2 flex-1 truncate">{filename}</span>
        )}
        {!tool && (
          <button disabled className={iconButton} aria-label={t('editor.masks.toggleAnalyticsTooltip')}>
            <ChartNoAxesCombined />
          </button>
        )}
        <button disabled className={iconButton} aria-label={t('contextMenus.editor.undo')}>
          <Undo2 />
        </button>
        <button disabled className={iconButton} aria-label={t('contextMenus.editor.redo')}>
          <Redo2 />
        </button>
        {!tool && (
          <button disabled className={iconButton} aria-label={t('editor.toolbar.history')}>
            <History />
          </button>
        )}
        {tool && (
          <button className={iconButton} aria-label={t('mobile.editor.gestures')} onClick={toolbox.help}>
            <CircleHelp />
          </button>
        )}
      </header>
      <div className="editor-workspace">
        <div className="viewer-area editor-loading">
          {preview && (
            <LoadingImage mode={mode} preview={preview} progress={preparing || failed ? undefined : progress} />
          )}
          {failed ? (
            <p role="alert" className={alertStyle}>
              {t('mobile.openFailed')} · {failed}
            </p>
          ) : (
            <LoadingStatus mode={mode} preparing={preparing} progress={progress} />
          )}
        </div>
        <div className="editor-controls" inert={!!failed}>
          {tool ? (
            <div className="editor-parameter">
              <div className="editor-readout">
                <span className="truncate px-2">{t(tool.label)}</span>
                {!failed && (
                  <span className="flex items-center gap-1 px-2 text-sm text-muted">
                    <LockKeyhole size={16} />
                    {status}
                  </span>
                )}
              </div>
              {tool.parameters && (
                <div
                  role="slider"
                  aria-disabled="true"
                  aria-label={t(tool.label)}
                  aria-valuetext={status}
                  className="flex h-touch items-center px-gutter opacity-50"
                >
                  <div className="relative h-3 w-full">
                    <RulerTicks />
                  </div>
                </div>
              )}
            </div>
          ) : (
            toolbox.shortcuts
          )}
        </div>
      </div>
      {tool ? (
        <footer className="bottom-bar flex justify-between px-2">
          <button className={iconButton} aria-label={t('modals.confirm.cancel')} onClick={toolbox.clear}>
            <X />
          </button>
          <button
            className="flex min-h-touch flex-col items-center justify-center gap-1 px-3 text-xs"
            disabled={!!failed}
            onClick={toolbox.show}
          >
            <LayoutGrid size={22} />
            {t('mobile.studio.tools')}
          </button>
          <button className={iconButton} aria-label={t('modals.confirm.confirm')} disabled>
            <Check />
          </button>
        </footer>
      ) : (
        <EditorNav
          openLooks={failed ? undefined : () => toolbox.openTool(looks)}
          openTools={failed ? undefined : toolbox.show}
        />
      )}
    </div>
  );
}

function EditorNav({
  openLooks,
  openTools,
  openExport,
}: {
  openLooks?: () => void;
  openTools?: () => void;
  openExport?: () => void;
}) {
  const { t } = useTranslation();
  const nav = [
    { label: looks.label, Icon: looks.Icon, action: openLooks },
    { label: 'mobile.studio.tools', Icon: LayoutGrid, action: openTools },
    { label: 'export.title', Icon: Upload, action: openExport },
  ] as const;
  return (
    <nav className="bottom-bar">
      {nav.map(({ label, Icon, action }) => (
        <button key={label} disabled={!action} className="px-1 active:bg-control" onClick={action}>
          <span className="bottom-bar-icon">
            <Icon size={22} />
          </span>
          <span className="max-w-full [overflow-wrap:anywhere]">{t(label)}</span>
        </button>
      ))}
    </nav>
  );
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const parameterHeight = 44;
const display = (p: Parameter, a: Adjustments) =>
  (p.min < 0 && p.read(a) > 0 ? '+' : '') + p.read(a).toFixed(digits(p));
const position = (p: Parameter, value: number) => {
  const scale = p.scale?.toPosition ?? Number;
  return (100 * (scale(value) - scale(p.min))) / (scale(p.max) - scale(p.min));
};
type Point = { x: number; y: number };
type Sheet = 'history' | 'snapshots' | 'export' | 'parameters' | 'value';
type Gesture = Point & {
  ruler?: boolean;
  stroke?: Stroke;
  start: Adjustments;
  parameter?: Parameter;
  index: number;
  view: typeof fitView;
  distance: number;
  axis?: 'x' | 'y' | 'hold';
};

function Studio({
  toolbox,
  opening,
  onRendered,
  onFailure,
  path,
  session,
  preview,
  onClose,
  onPersist,
  remote,
  devicePath,
  onCopyCreated,
  onSave,
  ...actions
}: MobileEditorProps & {
  path: string;
  session: Session;
  opening: boolean;
  toolbox: Toolbox;
  onRendered: () => void;
  onFailure: (detail: string) => void;
}) {
  const { t } = useTranslation();
  const { image } = session;
  const [steps, setSteps] = useState(session.steps);
  const [cursor, setCursor] = useState(steps.length - 1);
  const base = steps[cursor].state!;
  const [draft, setDraft] = useState(base);
  const resources = useResources(path, base);
  const [tool, setTool] = useState<MobileTool>();
  const [selectedIndex, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [sheet, setSheet] = useState<Sheet>();
  const [saveFailed, setSaveFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const save = useRef<{ leave: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [selection, setSelection] = useState<number>();
  const [original, setOriginal] = useState(false);
  const [requestedView, setView] = useState(fitView);
  const [scale, setScale] = useState(1);
  const area = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, centerOffset: 0, workspaceWidth: 0 });
  const [aspect, setAspect] = useState(image.width / image.height);
  const pointers = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const lastTap = useRef<{ parameter: Parameter; time: number }>(undefined);
  const timer = useRef<number>(0);
  const [parameters, setParameters] = useState<Parameter[]>([]);
  const index = selectedIndex < parameters.length ? selectedIndex : 0;
  const param = parameters[index];
  const { Panel, Overlay, Action } = tool ?? {};
  const light = tool === exposureTool;
  const [pending, setPending] = useState(false);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [primary, setPrimary] = useState<HTMLDivElement | null>(null);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const photo = fitPreview(size, aspect);
  const lastSize = useRef(photo);
  useLayoutEffect(() => {
    const prior = lastSize.current;
    if (!photo.width || !photo.height) return;
    lastSize.current = photo;
    if (prior.width && prior.height && (prior.width !== photo.width || prior.height !== photo.height)) {
      setView((current) =>
        current.scale === 1
          ? current
          : {
              ...current,
              x: (current.x * photo.width) / prior.width,
              y: (current.y * photo.height) / prior.height,
            },
      );
    }
  }, [photo.width, photo.height]);
  // Keep the requested framing when a resize temporarily limits the available pan.
  const view = limitPreviewPan(size, photo, requestedView);
  const props = {
    primary,
    toolbar,
    stage: original ? null : stage,
    startStroke: start,
    setPending,
    path,
    image,
    refreshResources: resources.refresh,
    zoom: view.scale,
    base,
    draft,
    setDraft,
    setParameters,
    setDragging,
  };
  const { width, height, top } = photo;
  // Centre on the screen until a scaled edge reaches the landscape tool panel.
  function horizontalPosition(position: typeof view) {
    const room = Math.max(0, (size.width - width * position.scale) / 2);
    return position.x + clamp(size.centerOffset, -room, room);
  }
  const resolution =
    width &&
    calculateTargetResolution(
      null,
      Math.max(width, height) * scale,
      window.devicePixelRatio,
      Math.max(image.width, image.height) *
        (draft.aiUpscaleEnabled && draft.activeTools.superResolution !== false ? 2 : 1),
    );
  const details = useDetailPreview(path, draft);
  const [analytics, setAnalytics] = useState(false);
  const [channel, setChannel] = useState('histogram');
  const [clipping, setClipping] = useState(base.showClipping);
  const hasHistogram = useEditorStore((s) => !!s.histogram);
  const hasWaveform = useEditorStore((s) => !!s.waveform);
  useEffect(() => {
    let active = true;
    subscribeAnalytics((source) => active && path === source).catch((error) =>
      console.error('Failed to subscribe to analytics:', error),
    );
    return () => {
      active = false;
      useEditorStore.getState().setEditor({ histogram: null, waveform: null });
    };
  }, [path]);
  const showClipping = analytics && clipping && !(onSave && sheet === 'export');
  const shown = useMemo(
    () => ({ ...draft, crop: tool?.uncropped ? null : draft.crop, showClipping }),
    [tool, draft, resources.revision, details.revision, showClipping],
  );
  const { frame, before, failed } = usePreview(shown, dragging, original, resolution, image, path, analytics);
  useEffect(() => {
    if (opening && failed) onFailure(failed);
  }, [opening, failed, onFailure]);
  const ready = !opening && !!frame && !failed && !saving && !pending;
  const confirmable =
    ready &&
    !details.message &&
    !dragging &&
    selection === undefined &&
    !original &&
    frame.adjustments === shown &&
    !frame.interactive;
  useLayoutEffect(() => {
    // Measure before the first paint so the loading preview never collapses to zero.
    const target = area.current!;
    function measure() {
      const { width, height, left } = target.getBoundingClientRect();
      const bounds = target.parentElement!.getBoundingClientRect();
      setSize({
        width,
        height,
        workspaceWidth: bounds.width,
        centerOffset: bounds.left - left + (bounds.width - width) / 2,
      });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer.current);
    };
  }, []);
  function stop() {
    window.clearTimeout(timer.current);
    gesture.current?.stroke?.(0, 0, 'cancel');
    pointers.current.clear();
    gesture.current = null;
    setSelection(undefined);
    setDragging(false);
    setOriginal(false);
    setScale(view.scale);
  }
  function cancel() {
    if (save.current) {
      save.current.leave = true;
      return;
    }
    if (saving) return;
    stop();
    setSaveFailed(false);
    if (toolbox.dialog) toolbox.cancel();
    else if (sheet) setSheet(sheet === 'snapshots' ? 'history' : undefined);
    else if (tool) {
      setParameters([]);
      setPending(false);
      if (draft.masks !== base.masks || draft.aiPatches !== base.aiPatches) forgetSentPatches();
      setDraft(base);
      setTool(undefined);
    } else onClose();
  }
  useLayoutEffect(() => {
    if (opening) return;
    function back(event: Event) {
      if (event.defaultPrevented) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    }
    window.addEventListener('mobile-back', back);
    return () => window.removeEventListener('mobile-back', back);
  });
  function openTool(next: MobileTool) {
    setSheet(undefined);
    setSaveFailed(false);
    setIndex(0);
    setExpanded(!next.compact);
    lastTap.current = undefined;
    setParameters(typeof next.parameters === 'function' ? next.parameters(image, base) : (next.parameters ?? []));
    setTool(next);
  }
  useLayoutEffect(() => {
    // Wait for an open search to settle before mounting tools that edit on entry (Auto Adjust).
    if (!opening && !toolbox.dialog && toolbox.selected) {
      openTool(toolbox.selected);
      toolbox.clear();
    }
  }, [opening, toolbox]);
  async function commit(target?: number) {
    if (saving || save.current || gesture.current) return;
    if (target === undefined) {
      if (!confirmable) return;
      if (isSameValue(draft, base)) return cancel();
    }
    save.current = { leave: false };
    setSaving(true);
    setSaveFailed(false);
    try {
      const entry = target === undefined ? undefined : steps[target];
      const next = entry
        ? (entry.state ?? adjustmentsFromMetadata(await invoke(Invokes.HistoryState, { path, id: entry.id })))
        : draft;
      const label = entry?.label ?? t(tool!.label);
      await invoke(Invokes.SaveMetadataAndUpdateThumbnail, {
        path,
        adjustments: next,
        historyKind: entry ? 'tool' : (tool?.historyKind ?? 'tool'),
        historyLabel: label,
      });
      const confirmed =
        entry || showClipping || tool?.uncropped
          ? await render({
              analytics: false,
              adjustments: next,
              interactive: false,
              original: false,
              resolution,
            }).catch(() => undefined)
          : frame?.blob;
      // Render from the already open original. A later hold in the viewer
      // must work offline and must preserve the confirmed crop and rotation.
      const comparison = confirmed
        ? await render({
            analytics: false,
            adjustments: next,
            interactive: false,
            original: true,
            resolution: Math.min(640, resolution),
          }).catch(() => undefined)
        : undefined;
      await rememberEdit(path, remote, confirmed, devicePath, JSON.stringify([next.crop, next.rotation]), comparison);
      const updated =
        target === undefined
          ? [...steps.slice(0, cursor + 1), { label, state: next }].slice(-MAX_HISTORY)
          : steps.map((step, i) => (i === target ? { ...step, state: next } : step));
      const historyIndex = target ?? updated.length - 1;
      if (updated.some((step) => !step.state)) {
        const persisted = await invoke<PersistedHistoryStep[]>(Invokes.HistoryList, { path }).catch(() => []);
        const synced = syncedHistory(
          {
            history: updated.map((step) => step.state ?? null),
            historyLabels: updated.map((step) => step.label),
            historySteps: updated,
            historyIndex,
          },
          persisted,
        );
        setSteps(
          synced.historySteps.map(({ id }, i) => ({
            id,
            label: synced.historyLabels[i] || t('editor.history.initial'),
            state: synced.history[i] ?? undefined,
          })),
        );
        setCursor(synced.historyIndex);
      } else {
        setSteps(updated);
        setCursor(historyIndex);
      }
      setParameters([]);
      if (next.masks !== draft.masks || next.aiPatches !== draft.aiPatches) forgetSentPatches();
      setDraft(next);
      setTool(undefined);
      setSheet(undefined);
      await onPersist?.();
      if (save.current.leave) onClose();
    } catch {
      setSaveFailed(true);
    } finally {
      save.current = null;
      setSaving(false);
    }
  }
  function location() {
    const [a, b] = pointers.current.values();
    return b
      ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) }
      : { ...a, distance: 0 };
  }
  function start(event: PointerEvent, stroke?: Stroke, ruler = false) {
    const points = pointers.current;
    if (!ready || points.size >= 2 || (!gesture.current && points.size)) return;
    area.current!.setPointerCapture(event.pointerId);
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    window.clearTimeout(timer.current);
    const touch: Gesture = { ...location(), start: draft, parameter: param, index, view, ruler };
    gesture.current?.stroke?.(0, 0, 'cancel');
    gesture.current = touch;
    if (points.size === 2) {
      setSelection(undefined);
      setDragging(false);
      setOriginal(false);
    } else if (stroke) {
      touch.stroke = stroke;
      setDragging(true);
    } else if (!ruler) {
      timer.current = window.setTimeout(() => {
        touch.axis = 'hold';
        setOriginal(true);
      }, 400);
    }
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const touch = gesture.current;
    if (!touch || !pointers.current.has(event.pointerId) || touch.axis === 'hold') return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (touch.stroke) return touch.stroke(event.clientX, event.clientY, 'move');
    const point = location();
    const dx = point.x - touch.x,
      dy = point.y - touch.y;
    if (!touch.axis) {
      if (!touch.distance && Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      window.clearTimeout(timer.current);
      touch.axis = touch.ruler || Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    const param = touch.parameter;
    if (touch.distance || !param) {
      const rect = event.currentTarget.getBoundingClientRect();
      const zoom = clamp(touch.view.scale * (touch.distance ? point.distance / touch.distance : 1), 1, 12);
      const ratio = zoom / touch.view.scale;
      const x = touch.x - rect.left - rect.width / 2,
        y = touch.y - rect.top - rect.height / 2;
      setView(
        limitPreviewPan(size, photo, {
          scale: zoom,
          x: x + dx - (x - horizontalPosition(touch.view)) * ratio,
          y: y + dy - (y - touch.view.y) * ratio,
        }),
      );
    } else if (touch.axis === 'y') {
      const next = clamp(touch.index - dy / parameterHeight, 0, parameters.length - 1);
      // Discard overscroll so reversing at either end moves the list immediately.
      touch.y = point.y;
      touch.index = next;
      setSelection(next);
      // Keep the highlight steady when the finger trembles near a row boundary.
      setIndex((current) => (Math.abs(next - current) > 0.55 ? Math.round(next) : current));
    } else {
      const scale = param.scale?.toPosition ?? Number;
      const fromPosition = param.scale?.fromPosition ?? Number;
      const next = fromPosition(
        scale(param.read(touch.start)) + (dx * (scale(param.max) - scale(param.min)) * 0.4) / size.workspaceWidth,
      );
      setDragging(true);
      setDraft(param.write(touch.start, steppedValue(next, param)));
    }
  }
  function end(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.delete(event.pointerId)) return;
    const touch = gesture.current;
    if (touch?.ruler && param && !touch.axis && event.type === 'pointerup') {
      const time = event.timeStamp;
      if (lastTap.current?.parameter === param && time - lastTap.current.time < 320) {
        resetValue();
        lastTap.current = undefined;
      } else lastTap.current = { parameter: param, time };
    } else lastTap.current = undefined;
    if (gesture.current?.stroke) {
      gesture.current.stroke(event.clientX, event.clientY, event.type === 'pointerup' ? 'finish' : 'cancel');
      gesture.current = null;
    }
    if (!pointers.current.size) stop();
    else {
      gesture.current = null;
      setScale(view.scale);
    }
  }
  const titles = {
    history: 'editor.toolbar.history',
    snapshots: 'editor.snapshots.title',
    export: 'export.title',
    value: param?.label ?? 'editor.adjustments.title',
    parameters: tool?.label ?? 'mobile.studio.tools',
  } as const;
  function resetValue() {
    if (light && param && param.read(draft) !== 0) setDraft(param.write(draft, 0));
  }
  return (
    <>
      <div
        inert={opening || !!toolbox.dialog || !!sheet || saving}
        aria-hidden={opening || !!toolbox.dialog || !!sheet}
        className={'editor-studio relative isolate flex min-h-0 flex-1 flex-col' + (opening ? ' invisible' : '')}
      >
        <header
          className="screen-header touch-none gap-0"
          onPointerDown={(event) => {
            if (event.target instanceof Element && !event.target.closest('button')) start(event);
          }}
        >
          {tool ? (
            <>
              <h2 className="mx-2 flex-1 truncate">{t(light ? 'mobile.editor.light' : tool.label)}</h2>
              {light && <LightHistory draft={draft} setDraft={setDraft} busy={pending || dragging || original} />}
              <button
                className="icon-button touch-manipulation"
                aria-label={t('modals.collage.original')}
                aria-pressed={original}
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  setOriginal(true);
                }}
                onLostPointerCapture={() => setOriginal(false)}
                onKeyDown={(event) => {
                  if (event.key === ' ' || event.key === 'Enter') setOriginal(true);
                }}
                onKeyUp={() => setOriginal(false)}
                onBlur={() => setOriginal(false)}
                onContextMenu={(event) => event.preventDefault()}
              >
                <Columns2 />
              </button>
              {light && (
                <button className={iconButton} aria-label={t('mobile.editor.gestures')} onClick={toolbox.help}>
                  <CircleHelp />
                </button>
              )}
            </>
          ) : (
            <>
              <button className={iconButton} aria-label={t('modals.culling.close')} onClick={cancel}>
                <ArrowLeft className="rtl:rotate-180" />
              </button>
              <span className="mx-2 flex-1 truncate">{path.split('/').pop()}</span>
              <button
                className={iconButton}
                aria-pressed={analytics}
                aria-label={t('editor.masks.toggleAnalyticsTooltip')}
                onClick={() => setAnalytics(!analytics)}
              >
                <ChartNoAxesCombined />
              </button>
              <button
                disabled={!cursor || !frame}
                className={iconButton}
                aria-label={t('contextMenus.editor.undo')}
                onClick={() => commit(cursor - 1)}
              >
                <Undo2 />
              </button>
              <button
                disabled={cursor === steps.length - 1 || !frame}
                className={iconButton}
                aria-label={t('contextMenus.editor.redo')}
                onClick={() => commit(cursor + 1)}
              >
                <Redo2 />
              </button>
              <button
                disabled={!frame}
                className={iconButton}
                aria-label={t('editor.toolbar.history')}
                onClick={() => setSheet('history')}
              >
                <History />
              </button>
            </>
          )}
        </header>
        {analytics && (
          <div className="editor-analytics shrink-0" data-editing={!!tool}>
            <Waveform
              touch
              displayMode={channel}
              setDisplayMode={setChannel}
              hasHistogram={hasHistogram}
              hasWaveform={hasWaveform}
              showClipping={clipping}
              onToggleClipping={() => setClipping(!clipping)}
            />
          </div>
        )}
        <div
          className="editor-workspace"
          onPointerDown={(event) => {
            // Unused space shares the photo's pointer capture, including gaps between controls.
            if (
              event.target === event.currentTarget ||
              (event.target instanceof Element &&
                event.target.matches('.editor-shortcuts, .editor-parameter, .editor-readout'))
            )
              start(event);
          }}
        >
          <div
            ref={area}
            className="editor-area relative grid touch-none place-items-center overflow-hidden"
            onPointerDown={start}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            onLostPointerCapture={end}
            onContextMenu={(event) => event.preventDefault()}
          >
            <div
              ref={setStage}
              className="absolute"
              style={{
                top,
                width,
                height,
                transform: 'translate(' + horizontalPosition(view) + 'px,' + view.y + 'px) scale(' + view.scale + ')',
              }}
            >
              {(frame || (!opening && preview)) && (
                <img
                  className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                  src={frame?.url ?? preview}
                  onError={() => {
                    if (opening && frame) onFailure('JPEG');
                  }}
                  alt=""
                  onLoad={({ currentTarget: img }) => {
                    if (frame) {
                      setAspect(img.naturalWidth / img.naturalHeight);
                      if (opening) onRendered();
                    }
                  }}
                />
              )}
              {before && original && (
                <img
                  className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                  src={before}
                  alt=""
                />
              )}
              {Overlay && !original && <Overlay {...props} />}
            </div>
            {selection !== undefined && (
              <div
                className="pointer-events-none absolute w-[calc(100%-2rem)] max-h-full max-w-xs overflow-hidden rounded-control text-sm"
                style={{ height: parameterHeight * 5 }}
              >
                <div
                  className="relative top-1/2 rounded-control bg-sheet/90 px-4"
                  style={{ transform: `translateY(${-(selection + 0.5) * parameterHeight}px)` }}
                >
                  {parameters.map((p, i) => (
                    <div
                      key={p.label}
                      className={
                        'flex items-center justify-between gap-2 ' +
                        (i === index ? 'bg-control font-medium text-ink' : 'text-muted')
                      }
                      style={{ height: parameterHeight }}
                    >
                      <span className="truncate">{t(p.label)}</span>
                      <span dir="ltr" className="w-[7ch] shrink-0 text-right font-medium tabular-nums">
                        {display(p, draft)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {original && before && <span className={badge + ' absolute top-3'}>{t('modals.collage.original')}</span>}
            {(!frame || saving || pending || (original && !before)) && !failed && (
              <LoaderCircle className="relative animate-spin rounded-full bg-black/60 p-2" size={44} />
            )}
            {details.message && !failed && !saveFailed && !original && (
              <p
                role={details.failed ? 'alert' : 'status'}
                className={
                  'pointer-events-none absolute bottom-3 mx-4 max-h-24 overflow-hidden rounded-control bg-sheet/95 p-2 text-sm [overflow-wrap:anywhere] ' +
                  (details.failed ? 'text-error' : 'text-ink')
                }
              >
                {details.message}
              </p>
            )}
            {(failed || saveFailed) && (
              <p role="alert" className={alertStyle}>
                {saveFailed
                  ? t('mobile.editor.saveFailed')
                  : t('video.timelapse.failedPhoto', { file: t('export.labels.image') }) + ' · ' + failed}
              </p>
            )}
          </div>
          <div
            className="editor-controls"
            key={tool?.label}
            inert={pending}
            style={{ '--photo-gap': Math.max(0, (size.height - height * view.scale) / 2 - 12) + 'px' } as CSSProperties}
          >
            {!tool &&
              (resources.missing?.length ? (
                <ResourceAlert resources={resources} adjustments={base} />
              ) : (
                ready && toolbox.shortcuts
              ))}
            {Panel && (
              <div hidden={!expanded} className="editor-panel">
                <Panel {...props} />
              </div>
            )}
            {Panel && <div ref={setPrimary} className="editor-primary" />}
            {param && (
              <div className="editor-parameter">
                <div className="editor-readout">
                  {parameters.length > 1 ? (
                    <button
                      aria-haspopup="dialog"
                      onClick={() => setSheet('parameters')}
                      className="flex min-w-0 items-center gap-1 px-2"
                    >
                      <span className="line-clamp-2 text-start leading-tight">{t(param.label)}</span>
                      <ChevronsUpDown className="shrink-0 text-muted" size={18} />
                    </button>
                  ) : (
                    <span className="truncate px-2">{t(param.label)}</span>
                  )}
                  <button
                    aria-haspopup="dialog"
                    className="shrink-0 px-2 font-medium text-marker tabular-nums"
                    onClick={() => setSheet('value')}
                  >
                    <output dir="ltr">
                      {display(param, draft)}
                      {param.unit && ' ' + param.unit}
                    </output>
                  </button>
                </div>
                <Ruler
                  parameter={param}
                  value={param.read(draft)}
                  start={(event) => start(event, undefined, true)}
                  change={(value) => setDraft(param.write(draft, value))}
                />
              </div>
            )}
          </div>
        </div>
        {tool ? (
          <footer className="bottom-bar flex justify-between gap-1 px-2">
            <button className={iconButton} aria-label={t('modals.confirm.cancel')} onClick={cancel}>
              <X />
            </button>
            {Action && <Action {...props} />}
            {light && <AutoLight {...props} disabled={!ready || dragging || original} />}
            {light && param && (
              <button
                className={iconButton}
                disabled={pending || !param.read(draft)}
                aria-label={t('ui.slider.reset')}
                onClick={resetValue}
              >
                <RotateCcw />
              </button>
            )}
            {Panel && (
              <div
                ref={setToolbar}
                inert={pending}
                className="flex min-w-0 items-center justify-center gap-1 empty:hidden"
              />
            )}
            {Panel && !tool.visual && (
              <button
                className={iconButton}
                aria-expanded={expanded}
                aria-label={t('library.folders.tooltips.moreOptions')}
                onClick={() => setExpanded(!expanded)}
              >
                <SlidersHorizontal size={22} />
              </button>
            )}
            <button
              className="icon-button text-marker"
              disabled={!confirmable}
              aria-label={t('modals.confirm.confirm')}
              onClick={() => commit()}
            >
              <Check />
            </button>
          </footer>
        ) : (
          <EditorNav
            openLooks={ready ? () => openTool(looks) : undefined}
            openTools={ready ? toolbox.show : undefined}
            openExport={ready ? () => setSheet('export') : undefined}
          />
        )}
      </div>
      {sheet && (
        <EditorSheet key={sheet} title={t(titles[sheet])} saving={saving} cancel={cancel}>
          {sheet === 'value' && param && (
            <PrecisionEntry
              parameter={param}
              value={param.read(draft)}
              apply={(value) => {
                setDraft(param.write(draft, value));
                setSheet(undefined);
              }}
            />
          )}
          {(sheet === 'history' || sheet === 'snapshots') && (
            <MobileHistory
              path={path}
              raw={image.is_raw}
              base={base}
              snapshots={sheet === 'snapshots'}
              showSnapshots={() => setSheet('snapshots')}
              onPersist={onPersist}
              onCopyCreated={onCopyCreated}
              setSaving={setSaving}
              preview={(next, state) => {
                forgetSentPatches();
                openTool(next);
                setDraft(state);
              }}
            />
          )}
          {sheet === 'history' && (
            <>
              {saveFailed && (
                <p role="alert" className="p-3 text-error">
                  {t('mobile.editor.saveFailed')}
                </p>
              )}
              {steps
                .map(({ label }, i) => (
                  <button
                    key={i}
                    disabled={i === cursor}
                    className="flex min-h-touch w-full items-center gap-3 rounded-control px-4 py-2 text-start text-sm active:bg-white/10 disabled:bg-control disabled:text-ink disabled:opacity-100"
                    onClick={() => commit(i)}
                  >
                    <span className="w-6 shrink-0 text-muted">{i}</span>
                    {label}
                    {i === cursor && <Check size={18} className="ms-auto shrink-0" />}
                  </button>
                ))
                .reverse()}
            </>
          )}
          {sheet === 'parameters' &&
            parameters.map((p, i) => (
              <button
                key={p.label}
                aria-pressed={i === index}
                className="flex min-h-touch w-full items-center justify-between gap-3 rounded-control px-4 aria-pressed:bg-control aria-pressed:font-medium"
                onClick={() => {
                  setIndex(i);
                  setSheet(undefined);
                }}
              >
                {t(p.label)}
                <span dir="ltr">{display(p, draft)}</span>
              </button>
            ))}
          {sheet === 'export' && (
            <MobileExport
              {...actions}
              onSave={onSave}
              preview={confirmable ? frame.blob : undefined}
              resources={resources}
              path={path}
              adjustments={base}
              setSaving={setSaving}
              close={() => setSheet(undefined)}
            />
          )}
        </EditorSheet>
      )}
    </>
  );
}

function Ruler({
  parameter: p,
  value,
  start,
  change,
}: {
  parameter: Parameter;
  value: number;
  start: (event: PointerEvent) => void;
  change: (value: number) => void;
}) {
  const { t } = useTranslation();
  const zero = position(p, clamp(0, p.min, p.max));
  const pin = clamp(position(p, value), 0, 100);
  return (
    <div
      dir="ltr"
      role="slider"
      tabIndex={0}
      aria-label={t(p.label)}
      aria-valuenow={value}
      aria-valuemin={p.min}
      aria-valuemax={p.max}
      className="relative flex h-touch touch-none items-center px-gutter focus-visible:outline"
      onPointerDown={start}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        let next;
        switch (event.key) {
          case 'ArrowRight':
          case 'ArrowUp':
            next = value + p.step;
            break;
          case 'ArrowLeft':
          case 'ArrowDown':
            next = value - p.step;
            break;
          case 'Home':
            next = p.min;
            break;
          case 'End':
            next = p.max;
            break;
          default:
            return;
        }
        event.preventDefault();
        change(steppedValue(next, p));
      }}
    >
      <div className="relative h-3 w-full">
        <RulerTicks /> <div className="absolute -top-1 h-5 w-0.5 bg-ink" style={{ left: zero + '%' }} />
        <div
          className="absolute top-1 h-1 bg-marker"
          style={{ left: Math.min(pin, zero) + '%', width: Math.abs(pin - zero) + '%' }}
        />
        <div className="absolute -top-2 h-7 w-1 -translate-x-1/2 rounded-full bg-marker" style={{ left: pin + '%' }} />
      </div>
    </div>
  );
}

function PrecisionEntry({
  parameter: p,
  value,
  apply,
}: {
  parameter: Parameter;
  value: number;
  apply: (next: number) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(value.toFixed(digits(p)));
  const next = parseValue(text, p);
  return (
    <form
      className="p-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (next !== undefined) apply(next);
      }}
    >
      <input
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        inputMode="decimal"
        dir="ltr"
        className="w-full bg-control px-4 text-lg"
        aria-label={t(p.label)}
        aria-invalid={next === undefined}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="mt-2 flex items-center justify-between gap-1">
        <button
          type="button"
          className={iconButton}
          onClick={() => setText(steppedValue((next ?? value) - p.step, p).toFixed(digits(p)))}
        >
          −
        </button>
        <button
          type="button"
          className={iconButton}
          onClick={() => setText(steppedValue((next ?? value) + p.step, p).toFixed(digits(p)))}
        >
          +
        </button>
        <span dir="ltr" className={next === undefined ? 'text-error' : 'text-muted'}>
          {p.min} … {p.max}
        </span>
        <button
          type="submit"
          className={iconButton}
          disabled={next === undefined}
          aria-label={t('modals.confirm.confirm')}
        >
          <Check />
        </button>
      </div>
    </form>
  );
}

function RulerTicks() {
  return (
    <>
      <div className="absolute inset-x-0 top-0.5 h-2 bg-[repeating-linear-gradient(90deg,var(--color-disabled)_0_1px,transparent_1px_2.5%)]" />
      <div className="absolute inset-x-0 -top-0.5 h-4 border-r border-muted bg-[repeating-linear-gradient(90deg,var(--color-muted)_0_1px,transparent_1px_12.5%)]" />
    </>
  );
}
