import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { Camera, Check, ClipboardPaste, Copy, CopyPlus, Lock, Plus } from 'lucide-react';
import { Invokes } from '@rapidraw/types/invokes';
import type { Snapshot } from '@rapidraw/types/editor';
import { createVirtualCopy } from '@rapidraw/store/useNavigatorStore';
import { useEditorStore } from '@rapidraw/store/useEditorStore';
import { useSettingsStore } from '@rapidraw/store/useSettingsStore';
import { adjustmentsFromMetadata, getDefaultAdjustmentsFor } from '@rapidraw/utils/developDefaults';
import { copyableAdjustments, pastePatch, type Adjustments } from '@rapidraw/utils/adjustments';
import { hasAiSubMasks, stripAiMaskResults } from '@rapidraw/utils/maskUtils';
import type { MobileTool } from './MobileTools';

interface Props {
  path: string;
  raw: boolean;
  base: Adjustments;
  snapshots: boolean;
  showSnapshots: () => void;
  preview: (tool: MobileTool, next: Adjustments) => void;
  onPersist?: () => Promise<void>;
  onCopyCreated?: (path: string) => void;
  setSaving: (busy: boolean) => void;
}

const row =
  'flex min-h-touch w-full items-center gap-3 rounded-control px-4 py-2 text-start text-sm active:bg-white/10 disabled:opacity-40 [&>svg]:shrink-0 [&>svg]:text-accent';

export default function MobileHistory({
  path,
  raw,
  base,
  snapshots,
  showSnapshots,
  preview,
  onPersist,
  onCopyCreated,
  setSaving,
}: Props) {
  const { t } = useTranslation();
  const [list, setList] = useState<Snapshot[]>();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<Snapshot>();
  const [confirm, setConfirm] = useState<'delete' | 'update'>();
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const canPaste = useEditorStore((s) => !!s.copiedAdjustments);
  useEffect(() => {
    if (!snapshots) return;
    let active = true;
    invoke<Snapshot[]>(Invokes.SnapshotList, { path }).then(
      (items) => {
        if (active) setList(items);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [path, snapshots]);
  async function run(action: () => Promise<void>) {
    setSaving(true);
    setFailed(false);
    try {
      await action();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  function change(cmd: Invokes) {
    return run(async () => {
      await invoke(cmd, {
        path,
        id: editing?.id,
        name: name.trim() || t('editor.snapshots.defaultName', { number: list!.length + 1 }),
        ...(cmd === Invokes.SnapshotCreate && { adjustments: base }),
      });
      setName('');
      setEditing(undefined);
      setConfirm(undefined);
      await onPersist?.();
      setList(await invoke(Invokes.SnapshotList, { path }));
    });
  }
  function copy(id?: string) {
    return run(async () => onCopyCreated!(await createVirtualCopy(path, id)));
  }
  return (
    <>
      {failed && (
        <p role="alert" className="p-3 text-error">
          {t('mobile.editor.saveFailed')}
        </p>
      )}
      {!snapshots ? (
        <div className="border-b border-white/10 pb-2 mb-2">
          <button className={row} onClick={showSnapshots}>
            <Camera size={20} />
            {t('editor.snapshots.title')}
          </button>
          <button
            className={row}
            onClick={() =>
              run(async () => {
                const defaults = await getDefaultAdjustmentsFor(path).catch(() => null);
                useEditorStore.getState().setEditor({
                  copiedAdjustments: copyableAdjustments(base, raw),
                  copiedAdjustmentsDefaults: defaults,
                });
                setCopied(true);
              })
            }
          >
            {copied ? <Check size={20} /> : <Copy size={20} />}
            {t(copied ? 'editor.metadata.copied' : 'contextMenus.editor.copyAdjustments')}
          </button>
          <button
            className={row}
            disabled={!canPaste}
            onClick={() => {
              const { copiedAdjustments, copiedAdjustmentsDefaults } = useEditorStore.getState();
              const patch = pastePatch(
                copiedAdjustments!,
                copiedAdjustmentsDefaults,
                useSettingsStore.getState().appSettings?.copyPasteSettings,
              );
              if (!raw && patch.cameraMatch) patch.cameraMatch = false;
              if (patch.masks && hasAiSubMasks(patch.masks)) patch.masks = stripAiMaskResults(patch.masks);
              preview(
                { label: 'contextMenus.editor.pasteAdjustments', Icon: ClipboardPaste, historyKind: 'paste' },
                { ...base, ...patch },
              );
            }}
          >
            <ClipboardPaste size={20} />
            {t('contextMenus.editor.pasteAdjustments')}
          </button>
          {onCopyCreated && (
            <button className={row} onClick={() => copy()}>
              <CopyPlus size={20} />
              {t('editor.snapshots.virtualCopy')}
            </button>
          )}
        </div>
      ) : (
        list && (
          <>
            <div className="flex flex-wrap gap-2 p-2">
              <input
                aria-label={t('editor.snapshots.title')}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t('editor.snapshots.defaultName', { number: list.length + 1 })}
                className="min-h-touch min-w-0 flex-1 rounded-control bg-black/30 px-3"
              />
              <button
                className="flex min-h-touch items-center gap-2 text-sm text-accent"
                disabled={!!editing && !name.trim()}
                onClick={() => change(editing ? Invokes.SnapshotRename : Invokes.SnapshotCreate)}
              >
                <Plus size={18} />
                {t(editing ? 'editor.snapshots.rename' : 'editor.snapshots.create')}
              </button>
            </div>
            {editing && (
              <>
                <button
                  className={row}
                  onClick={() => {
                    setEditing(undefined);
                    setConfirm(undefined);
                    setName('');
                  }}
                >
                  {t('modals.confirm.cancel')}
                </button>
                {!editing.linked &&
                  (['update', 'delete'] as const).map((action) => (
                    <button
                      key={action}
                      className={row}
                      onClick={() =>
                        confirm === action
                          ? change(action === 'delete' ? Invokes.SnapshotDelete : Invokes.SnapshotUpdate)
                          : setConfirm(action)
                      }
                    >
                      {t(`editor.snapshots.${action}`)}
                      {confirm === action && <strong>{t('modals.confirm.confirm')}</strong>}
                    </button>
                  ))}
                {onCopyCreated && (
                  <button className={row} onClick={() => copy(editing.id)}>
                    {t('editor.snapshots.virtualCopy')}
                  </button>
                )}
              </>
            )}
            {!list.length && <p className="p-3 text-sm text-muted">{t('editor.snapshots.empty')}</p>}
            {list
              .slice()
              .reverse()
              .map((snapshot) => (
                <div key={snapshot.id} className="flex items-center border-t border-white/10">
                  <button
                    className={row + ' min-w-0 break-all'}
                    onClick={() =>
                      run(async () =>
                        preview(
                          { label: 'editor.snapshots.title', Icon: Camera, historyKind: 'snapshot' },
                          adjustmentsFromMetadata(await invoke(Invokes.SnapshotState, { path, id: snapshot.id })),
                        ),
                      )
                    }
                  >
                    {snapshot.linked && <Lock size={16} />}
                    {snapshot.name}
                  </button>
                  <button
                    className="min-h-touch shrink-0 px-3 text-sm text-accent"
                    onClick={() => {
                      setName(snapshot.name);
                      setEditing(snapshot);
                      setConfirm(undefined);
                    }}
                  >
                    {t('ui.toolbar.more')}
                  </button>
                </div>
              ))}
          </>
        )
      )}
    </>
  );
}
