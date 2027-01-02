import { linkLocalEdit } from './recentEdits';
import { ResourceAlert, type useResources } from './MobileResources';
import { invoke } from '@tauri-apps/api/core';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import ImmichConflict, { syncError } from './ImmichConflict';
import type { Saved } from './ImmichViewer';
import { CloudUpload, Download, Save, Share2 } from 'lucide-react';
import type { Adjustments } from '@rapidraw/utils/adjustments';

export interface OutputActions {
  exportPair?: boolean;
  localTarget?: { scope: string; published: (saved: Saved) => void };
  onSave?: (adjustments: Adjustments, preview: Blob) => Promise<void>;
}

interface Props extends OutputActions {
  preview?: Blob;
  resources: ReturnType<typeof useResources>;
  path: string;
  adjustments: Adjustments;
  setSaving: (saving: boolean) => void;
  close: () => void;
}

export default function MobileExport({
  path,
  adjustments,
  resources,
  exportPair,
  localTarget,
  onSave,
  preview,
  setSaving,
  close,
}: Props) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState('');
  const [conflict, setConflict] = useState<string>();
  const upload =
    localTarget &&
    (async () => {
      try {
        const result = await invoke<Saved | { conflict: string }>('mobile_immich_import', {
          scope: localTarget.scope,
          path,
          adjustments,
        });
        if ('conflict' in result) {
          setConflict(result.conflict);
          return null;
        }
        await linkLocalEdit(path, localTarget.scope, result.cover);
        localTarget.published(result);
        if (preview)
          window.dispatchEvent(
            new CustomEvent('irris-local-published', {
              detail: { scope: localTarget.scope, path, saved: result, preview },
            }),
          );
        return true;
      } finally {
        window.dispatchEvent(new Event('immich-pending'));
      }
    });
  const output = (share: boolean, tiff = false) =>
    invoke<boolean | null>('mobile_output', { path, adjustments, share, tiff });
  const actions = [
    ...(onSave
      ? [{ label: 'immich.settings.save' as const, Icon: Save, run: preview && (() => onSave(adjustments, preview)) }]
      : upload
        ? [{ label: 'mobile.localUpload.save' as const, Icon: CloudUpload, run: upload }]
        : []),
    ...(exportPair
      ? [
          {
            label: 'mobile.storage.exportPair' as const,
            Icon: Download,
            run: () => invoke<boolean | null>('mobile_export_pair', { path }),
          },
        ]
      : []),
    { label: 'mobile.studio.share', Icon: Share2, run: () => output(true) },
    { label: 'mobile.studio.localExport', Icon: Download, run: () => output(false) },
    { label: 'export.file.tiffBitDepth16', Icon: Download, run: () => output(false, true) },
  ] as const;
  return (
    <>
      <ResourceAlert resources={resources} adjustments={adjustments} />
      {actions.map(({ label, Icon, run }) => (
        <button
          key={label}
          disabled={resources.missing?.length !== 0 || !run}
          className="flex min-h-14 w-full items-center gap-4 rounded-control px-4 text-start active:bg-white/10"
          onClick={async () => {
            if (!run || resources.missing?.length !== 0) return;
            setSaving(true);
            setFailed('');
            try {
              if ((await run()) !== null) close();
            } catch (reason) {
              resources.refresh();
              setFailed(
                t(
                  reason === 'offline' && !localTarget
                    ? 'immich.sync.offline'
                    : (syncError(reason) ?? 'export.status.failed'),
                ),
              );
            } finally {
              setSaving(false);
            }
          }}
        >
          <Icon className="shrink-0 text-accent" />
          <span>
            {label === 'export.file.tiffBitDepth16' ? t('mobile.studio.localExport') + ' · TIFF ' : ''}
            {t(label)}
            {label === 'mobile.localUpload.save' && (
              <span className="block text-xs text-muted">{t('immich.export.withOriginal')}</span>
            )}
          </span>
        </button>
      ))}
      {conflict && localTarget && (
        <ImmichConflict
          scope={localTarget.scope}
          assetId={conflict}
          close={() => setConflict(undefined)}
          resolved={() => {
            setConflict(undefined);
            window.dispatchEvent(new Event('immich-resume'));
          }}
          error={() => t('mobile.editor.saveFailed')}
        />
      )}
      {failed && (
        <p role="alert" className="px-4 text-error">
          {failed}
        </p>
      )}
    </>
  );
}
