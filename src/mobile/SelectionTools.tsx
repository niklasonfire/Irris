import { MAX_BURST_FRAMES, type ImageFile, type MergeKind } from '@rapidraw/types/library';
import { CloudUpload, Combine, Grid2X2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isDevicePath, type DevicePhoto } from './DeviceAlbums';
import { displayLocal, type GalleryItem } from './gallery';
import type { FileOrigin, TransferOptions } from './uploadQueue';
import { ActionMenu } from './ImmichActionUI';

export interface SelectionTools {
  devices?: ReadonlyMap<string, DevicePhoto>;
  unavailable?: Set<string>;
  checksums?: Record<string, string>;
  tile?: (image: ImageFile) => ReactNode;
  actions: {
    upload?: (paths: string[], options?: TransferOptions) => Promise<boolean>;
    compose: (kind: MergeKind | 'collage', paths: string[], finish: () => void) => void;
  };
}

export function selectionName(item: GalleryItem, local?: SelectionTools) {
  const path = displayLocal(item)?.path;
  return path
    ? (local?.devices?.get(path)?.name ?? path.slice(path.lastIndexOf('/') + 1))
    : item.remote?.originalFileName;
}

export type SelectionOriginal = { path: string; name: string; checksum?: string; origin?: FileOrigin };

export function needsOriginalAccess(path: string, device?: DevicePhoto) {
  // The MediaStore version captures location access at hash time. Never
  // accept redacted bytes just because an updated grant is now available.
  return isDevicePath(path) && (!device || device.original === false || device.version.startsWith('false:'));
}

export function originalFiles(originals: SelectionOriginal[]) {
  return Object.fromEntries(originals.map(({ path, name, checksum, origin }) => [path, { name, checksum, origin }]));
}

const merges = [
  ['hdr', 'contextMenus.editor.mergeHdr', 9],
  ['panorama', 'contextMenus.editor.stitchPanorama', 30],
  ['focusStack', 'contextMenus.merge.focusStack', Infinity],
  ['burstDenoise', 'contextMenus.merge.burstDenoise', MAX_BURST_FRAMES],
  ['longExposure', 'contextMenus.merge.longExposure', MAX_BURST_FRAMES],
] as const;

export function useSelectionTools(
  items: GalleryItem[] = [],
  local?: SelectionTools,
  finish?: () => void,
  viewer = false,
) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<'collage' | 'merge' | 'choose' | 'upload'>();
  if (!local || !finish) return { actions: [], originals: [] };
  const { compose, upload } = local.actions;
  const sources = items.flatMap((item) => {
    const file = displayLocal(item);
    if (!file || file.is_offline || local.unavailable?.has(file.path)) return [];
    const path = file.path;
    const device = local.devices?.get(path);
    const name = selectionName(item, local);
    const origin = device ? { card: device.volume !== 'internal', volume: device.volume || undefined } : undefined;
    const original =
      (item.match ? !item.match.blockedUpload : !item.cloud && !item.uncertainMatch) &&
      !file.is_virtual_copy &&
      !path.includes('?vc=');
    return [
      {
        path,
        name: name ?? path,
        checksum: local.checksums?.[path],
        origin,
        original,
        redacted: needsOriginalAccess(path, device),
      },
    ];
  });
  const originals = sources.filter(({ original }) => original);
  const needsAccess = originals.some(({ redacted }) => redacted);
  const close = () => setDialog(undefined);
  const targets = dialog === 'upload' ? originals : sources;
  const paths = targets.map(({ path }) => path);
  const start = (kind: MergeKind | 'collage') => {
    close();
    compose(kind, paths, finish);
  };
  const partial = sources.length < items.length;
  const available = t('mobile.selection.available', { number: sources.length });
  const uploadDetail = t('mobile.selection.toImmich', { number: originals.length });
  const labels = {
    collage: t('contextMenus.thumbnail.collage', { count: sources.length }),
    merge: t('contextMenus.merge.title'),
    upload: t('mobile.selection.upload'),
  };
  const actions = [];
  if (upload && originals.length)
    actions.push({
      label: labels.upload,
      detail: needsAccess ? t('mobile.device.original') : uploadDetail,
      disabled: needsAccess,
      icon: CloudUpload,
      run: () => setDialog('upload'),
    });
  if (sources.length && !viewer) {
    actions.push({
      label: labels.collage,
      detail: partial || sources.length > 9 ? available : undefined,
      icon: Grid2X2,
      disabled: sources.length > 9,
      run: () => (partial ? setDialog('collage') : start('collage')),
    });
    actions.push({
      label: labels.merge,
      detail: (partial ? available + ' · ' : '') + t('mobile.selection.tools'),
      icon: Combine,
      run: () => setDialog(partial ? 'merge' : 'choose'),
    });
  }
  return {
    actions,
    needsAccess,
    originals: upload && !needsAccess ? originals : [],
    dialog: dialog && (
      <ActionMenu
        remote={false}
        title={dialog === 'choose' ? labels.merge : labels[dialog]}
        name={dialog === 'upload' ? uploadDetail : available}
        close={close}
      >
        {dialog === 'choose' ? (
          merges.map(([kind, label, max]) => (
            <button
              key={kind}
              className="min-h-touch text-start"
              disabled={paths.length < 2 || paths.length > max}
              onClick={() => start(kind)}
            >
              {t(label)}
            </button>
          ))
        ) : (
          <>
            {targets.length < items.length && (
              <p className="my-2 text-sm text-muted">
                {t('mobile.selection.unchanged', { number: items.length - targets.length })}
              </p>
            )}
            <ul className="mb-2 max-h-[28dvh] shrink-0 overflow-y-auto text-sm">
              {targets.map(({ path, name }) => (
                <li className="[overflow-wrap:anywhere]" key={path}>
                  {name}
                </li>
              ))}
            </ul>
            <button
              className="primary-button bg-marker font-semibold text-canvas"
              disabled={!paths.length || (dialog === 'collage' && paths.length > 9)}
              onClick={() => {
                if (dialog === 'upload') {
                  if (!upload || needsAccess) return;
                  void upload(paths, { files: originalFiles(originals) }).then((accepted) => {
                    if (accepted) {
                      close();
                      if (!viewer) finish();
                    }
                  });
                } else if (dialog === 'merge') setDialog('choose');
                else start('collage');
              }}
            >
              {labels[dialog]}
            </button>
          </>
        )}
        <button className="min-h-touch text-start text-accent" onClick={close}>
          {t('library.header.cancel')}
        </button>
      </ActionMenu>
    ),
  };
}
