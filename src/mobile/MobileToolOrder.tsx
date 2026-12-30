import {
  DndContext,
  PointerSensor,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  pointerWithin,
} from '@dnd-kit/core';
import { ArrowUp, ArrowDown, Check, GripVertical, RotateCcw, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { saveOrder, savedOrder } from './toolPreferences';
import { useTranslation } from 'react-i18next';
import { tools, themes, type MobileTool } from './MobileTools';

const modes = ['rapidraw', 'thematic', 'custom'] as const;
type Mode = (typeof modes)[number];

interface Order {
  mode: Mode;
  custom: MobileTool[];
}

async function readOrder(): Promise<Order | null> {
  try {
    const saved = await savedOrder().catch(savedOrder);
    const mode = modes.find((mode) => mode === saved?.mode) ?? 'rapidraw';
    // Translation keys identify tools across languages. Ignore retired keys and append new tools.
    const labels = Array.isArray(saved?.custom) ? saved.custom : [];
    const byLabel = new Map<string, MobileTool>(tools.map((tool) => [tool.label, tool]));
    const custom = [...new Set([...labels, ...byLabel.keys()])].flatMap((label) => byLabel.get(label) ?? []);
    return { mode, custom };
  } catch {
    // Keep all tools usable, but never let a failed read overwrite an existing custom list.
    return null;
  }
}

export function useToolOrder() {
  const [order, setOrder] = useState<Order | null>();
  useEffect(() => {
    let active = true;
    void readOrder().then((saved) => {
      if (active) setOrder(saved);
    });
    return () => {
      active = false;
    };
  }, []);
  return [order, setOrder] as const;
}

function visible(tools: readonly MobileTool[], aiDisabled: boolean) {
  return tools.filter((item) => !aiDisabled || !item.requiresAi);
}

interface PickerProps {
  order: Order | null;
  aiDisabled: boolean;
  openTool: (tool: MobileTool) => void;
}

function toolGroups(order: Order | null) {
  const { mode, custom } = order ?? { mode: 'rapidraw', custom: tools };
  return mode === 'thematic' ? themes : [{ title: null, tools: mode === 'custom' ? custom : tools }];
}

export function ToolShortcuts({ order, aiDisabled, openTool }: PickerProps) {
  const { t, i18n } = useTranslation();
  const items = toolGroups(order).flatMap((group) => visible(group.tools, aiDisabled));
  return (
    <div lang={i18n.language} className="editor-shortcuts">
      {items.slice(0, 4).map((item) => (
        <button key={item.label} onClick={() => openTool(item)} aria-label={t(item.label)}>
          <item.Icon size={22} />
          <span className="line-clamp-2 hyphens-auto [overflow-wrap:anywhere]">{t(item.label)}</span>
        </button>
      ))}
    </div>
  );
}

export function ToolGrid({ order, aiDisabled, openTool }: PickerProps) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const term = query.trim().toLocaleLowerCase(i18n.language);
  const groups = toolGroups(order)
    .map((group) => ({
      title: group.title,
      tools: visible(group.tools, aiDisabled).filter(({ label }) =>
        t(label).toLocaleLowerCase(i18n.language).includes(term),
      ),
    }))
    .filter((group) => group.tools.length);
  return (
    <div lang={i18n.language} className="flex min-h-0 flex-col">
      <label className="mb-2 flex shrink-0 items-center gap-2 rounded-lg bg-control px-3 text-muted">
        <Search size={20} />
        <input
          type="search"
          className="min-w-0 flex-1 text-ink placeholder:text-muted"
          aria-label={t('mobile.search')}
          placeholder={t('mobile.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div key={term} className="min-h-0 overflow-y-auto overscroll-contain">
        {!groups.length && (
          <p role="status" className="py-6 text-center text-muted">
            {t('library.search.noResults')}
          </p>
        )}
        {!order && (
          <p role="alert" className="p-3 text-error">
            {t('mobile.toolOrder.title')} · {t('mobile.diagnostics.failed')}
          </p>
        )}
        {groups.map((group) => (
          <section key={group.title} aria-label={group.title ? t(group.title) : undefined}>
            {group.title && (
              <h3 className="mx-4 mt-4 mb-2 border-b border-line pb-2 text-sm font-medium text-muted">
                {t(group.title)}
              </h3>
            )}
            <div className="editor-tool-grid">
              {group.tools.map((item) => (
                <button
                  key={item.label}
                  className="flex min-h-touch flex-col items-center gap-2 rounded-lg px-1 py-3 text-center text-xs hyphens-auto [overflow-wrap:anywhere] active:bg-line"
                  onClick={() => openTool(item)}
                >
                  <item.Icon size={24} />
                  <span className="max-w-full">{t(item.label)}</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

export function ToolOrder({
  order,
  aiDisabled,
  onSave,
  setSaving,
}: {
  order: Order;
  aiDisabled: boolean;
  onSave: (order: Order) => void;
  setSaving: (saving: boolean) => void;
}) {
  const { t } = useTranslation();
  const [{ mode, custom }, setOrder] = useState(order);
  const [error, setError] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const rows = visible(custom, aiDisabled);
  function move(from: MobileTool, to: MobileTool) {
    const next = [...custom];
    next.splice(custom.indexOf(from), 1);
    next.splice(custom.indexOf(to), 0, from);
    setOrder({ mode, custom: next });
    setAnnouncement(t(from.label) + ' ' + (rows.indexOf(to) + 1) + ' / ' + rows.length);
  }
  return (
    <form
      id="tool-order"
      onSubmit={async (event) => {
        event.preventDefault();
        setSaving(true);
        try {
          await saveOrder({ mode, custom: custom.map((tool) => tool.label) });
          onSave({ mode, custom });
        } catch {
          setError(true);
        } finally {
          setSaving(false);
        }
      }}
    >
      {error && (
        <p role="alert" className="sticky top-0 z-10 bg-sheet p-3 text-error">
          {t('mobile.editor.saveFailed')}
        </p>
      )}
      {modes.map((option) => (
        <button
          type="button"
          key={option}
          className="flex w-full items-center justify-between gap-2 px-4 py-2 text-start [overflow-wrap:anywhere] aria-pressed:bg-control active:bg-line"
          aria-pressed={option === mode}
          onClick={() => setOrder({ mode: option, custom })}
        >
          {t(`mobile.toolOrder.${option}`)}
          {option === mode && <Check size={20} className="shrink-0" />}
        </button>
      ))}
      <button
        type="button"
        className="flex w-full items-center gap-2 px-4 py-2 text-start text-sm text-muted [overflow-wrap:anywhere] active:bg-line"
        onClick={() => setOrder({ mode: 'rapidraw', custom: tools })}
      >
        <RotateCcw size={16} className="shrink-0" />
        {t('editor.adjustments.actions.resetPanelLayout')}
      </button>
      <span role="status" className="sr-only">
        {announcement}
      </span>
      {mode === 'custom' && (
        <DndContext
          sensors={sensors}
          collisionDetection={pointerWithin}
          accessibility={{
            screenReaderInstructions: { draggable: '' },
            announcements: {
              onDragStart: () => undefined,
              onDragOver: () => undefined,
              onDragEnd: () => undefined,
              onDragCancel: () => undefined,
            },
          }}
          onDragEnd={({ active, over }) => {
            const from = rows.find((item) => item.label === active.id);
            const to = rows.find((item) => item.label === over?.id);
            if (from && to && from !== to) move(from, to);
          }}
        >
          <ol className="mt-2 border-t border-line">
            {rows.map((tool, index) => (
              <ToolRow key={tool.label} tool={tool} previous={rows[index - 1]} next={rows[index + 1]} move={move} />
            ))}
          </ol>
        </DndContext>
      )}
    </form>
  );
}

function ToolRow({
  tool,
  previous,
  next,
  move,
}: {
  tool: MobileTool;
  previous?: MobileTool;
  next?: MobileTool;
  move: (from: MobileTool, to: MobileTool) => void;
}) {
  const { t } = useTranslation();
  const id = tool.label;
  const drag = useDraggable({ id });
  const drop = useDroppable({ id });
  return (
    <li
      ref={drop.setNodeRef}
      className="border-b border-line"
      style={drop.isOver ? { background: 'var(--color-line)' } : undefined}
    >
      <div
        ref={drag.setNodeRef}
        className="flex items-center"
        style={
          drag.transform
            ? {
                transform: `translateY(${drag.transform.y}px)`,
                position: 'relative',
                zIndex: 1,
                background: 'var(--color-control)',
              }
            : undefined
        }
      >
        <span aria-hidden="true" className="icon-button cursor-grab touch-none text-muted" {...drag.listeners}>
          <GripVertical size={20} />
        </span>
        <span className="flex-1 py-2 text-sm [overflow-wrap:anywhere]">{t(tool.label)}</span>
        {(
          [
            { label: 'mobile.toolOrder.up', target: previous, Icon: ArrowUp },
            { label: 'mobile.toolOrder.down', target: next, Icon: ArrowDown },
          ] as const
        ).map(({ label, target, Icon }) => (
          <button
            key={label}
            type="button"
            className="icon-button aria-disabled:text-disabled active:bg-line"
            aria-label={t(label) + ' ' + t(tool.label)}
            aria-disabled={!target}
            onClick={() => target && move(tool, target)}
          >
            <Icon size={18} />
          </button>
        ))}
      </div>
    </li>
  );
}
