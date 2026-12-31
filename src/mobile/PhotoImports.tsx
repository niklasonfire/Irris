import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen, ImagePlus, LoaderCircle } from 'lucide-react';
import { ImportResults, type ImportBatch } from './ImportResults';
import { importPhotos } from './photoImport';

export function PhotoImports({
  onImported,
  close,
  onUpload,
}: {
  onImported: () => void;
  close: () => void;
  onUpload?: (paths: string[]) => void;
}) {
  const { t } = useTranslation();
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState(false);
  const [batch, setBatch] = useState<ImportBatch>();
  const [files, setFiles] = useState<string[]>();
  const [single, setSingle] = useState<{ name: string; uri: string }>();

  async function pick(action: () => Promise<void>) {
    setImporting(true);
    setImportError(false);
    try {
      await action();
    } catch {
      setImportError(true);
    } finally {
      setImporting(false);
    }
  }

  async function pickPhotos() {
    const uris = await invoke<string[] | null>('mobile_pick_photos');
    if (!uris?.length) return;
    const resolveName = (uriStr: string) => invoke<string>('resolve_android_content_uri_name', { uriStr });
    if (uris.length === 1) {
      const [uri] = uris;
      setSingle({ name: await resolveName(uri), uri });
      return;
    }
    const items: ImportBatch['items'] = [];
    setBatch({ total: uris.length, items: [] });
    for await (const progress of importPhotos(uris, {
      resolveName,
      copy: ({ name, uri }) => invoke<string>('mobile_import_document', { name, uri, sidecar: null }),
    })) {
      items[progress.index] = progress;
      setBatch({ total: uris.length, items: [...items] });
    }
    onImported();
  }

  async function pickFolder() {
    const names = await invoke<string[] | null>('mobile_pick_folder');
    if (names) setFiles(names);
  }

  async function importPhoto(name: string, withEdits = false) {
    const sidecar = withEdits ? await open({ multiple: false }) : null;
    if (withEdits && !sidecar) return;
    const path = await invoke<string>('mobile_import_document', { name, uri: single?.uri, sidecar });
    setBatch({ total: 1, items: [{ index: 0, name, status: 'saved', path }] });
    onImported();
  }

  return (
    <>
      {importError && (
        <p role="alert" className="px-gutter py-2 text-center text-sm text-error">
          {t('mobile.importFailed')}
        </p>
      )}
      {batch ? (
        <ImportResults batch={batch} close={close} upload={onUpload} />
      ) : importing ? (
        <LoaderCircle className="mx-auto mt-12 animate-spin" />
      ) : files || single ? (
        <div className="flex flex-col gap-2 px-gutter text-sm">
          <button onClick={close} className="min-h-touch self-start text-accent">
            {t('modals.collage.cancel')}
          </button>
          {single ? (
            <>
              <span className="break-all">{single.name}</span>
              <button
                className="min-h-touch rounded-control bg-control"
                onClick={() => void pick(() => importPhoto(single.name))}
              >
                {t('library.jobs.kinds.import')}
              </button>
              <button
                className="primary-button break-all"
                onClick={() => void pick(() => importPhoto(single.name, true))}
              >
                {t('mobile.storage.importPair', { name: single.name })}
              </button>
            </>
          ) : files?.length ? (
            files.map((name) => (
              <button
                key={name}
                className="min-h-touch border-b border-control text-start break-all"
                onClick={() => void pick(() => importPhoto(name))}
              >
                {name}
              </button>
            ))
          ) : (
            t('library.grid.emptyViews.all')
          )}
        </div>
      ) : (
        <div className="flex gap-2 p-gutter text-sm font-medium">
          <button disabled={importing} onClick={() => void pick(pickFolder)} className="gallery-action">
            <FolderOpen size={20} />
            {t('library.splash.openFolder')}
          </button>
          <button
            disabled={importing}
            onClick={() => void pick(pickPhotos)}
            className="gallery-action bg-marker text-canvas active:bg-amber-400"
          >
            <ImagePlus size={20} />
            {t('library.jobs.kinds.import')}
          </button>
        </div>
      )}
    </>
  );
}
