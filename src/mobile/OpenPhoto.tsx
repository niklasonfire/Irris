import { invoke } from '@tauri-apps/api/core';
import { ChevronRight, FileImage, FolderOpen, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionFeedback, ActionMenu, ActionNotices } from './ImmichActionUI';
import type { DevicePhoto } from './DeviceAlbums';
import { useDevicePreview } from './ImmichViewer';
import MobileEditor from './MobileEditor';
import { sourceThumbnail } from './uploadSource';
import { useLocalThumbnail } from './useLocalThumbnail';

export interface OpenDocument {
  path: string;
  token: string;
  linked: boolean;
  conflict: boolean;
}

interface FolderPhoto {
  path: string;
  name: string;
  sidecar: boolean;
}

function FolderThumbnail({ path }: { path: string }) {
  const tile = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(tile.current!);
    return () => observer.disconnect();
  }, []);
  const src = useLocalThumbnail(visible ? path : undefined, sourceThumbnail);
  return (
    <span ref={tile} className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-control bg-control">
      {src ? <img src={src} className="size-full object-cover" alt="" /> : <FileImage size={22} />}
    </span>
  );
}

function release({ token }: OpenDocument) {
  void invoke('mobile_close_document', { token }).catch(() => {});
}

function DocumentEditor({
  document,
  devicePath,
  device,
  close,
}: {
  document?: OpenDocument;
  devicePath?: string;
  device?: DevicePhoto;
  close: () => void;
}) {
  const { t } = useTranslation();
  const preview = useDevicePreview(device);
  const [notice, setNotice] = useState(document?.conflict ? 'conflict' : document?.linked === false ? 'local' : '');
  useEffect(() => {
    if (!document || device) return;
    let active = true;
    function resume() {
      if (window.document.hidden) return;
      void invoke<boolean>('mobile_document_status', { path: document!.path, persist: false })
        .catch(() => false)
        .then((linked) => {
          if (active && !linked) setNotice('local');
        });
    }
    window.document.addEventListener('visibilitychange', resume);
    return () => {
      active = false;
      window.document.removeEventListener('visibilitychange', resume);
    };
  }, [document, device]);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  return (
    <>
      <MobileEditor
        path={document?.path}
        devicePath={devicePath}
        preview={preview ?? undefined}
        startup={device && { filename: device.name, progress: { phase: 'preparing' }, choosing: false }}
        exportPair
        onPersist={async () => {
          if (!document || device) return setNotice('local');
          try {
            const linked = await invoke<boolean>('mobile_document_status', { path: document.path, persist: true });
            setNotice(linked ? '' : document.conflict ? 'conflict' : 'local');
          } catch {
            // The folder grant or the sidecar may have changed since opening.
            // The confirmed working copy is safe in Irris in either case.
            setNotice('conflict');
          }
        }}
        onClose={close}
      />
      {notice && (
        <div className="pointer-events-none fixed inset-0 z-30">
          <ActionNotices>
            <ActionFeedback
              message={t(notice === 'conflict' ? 'mobile.openPhoto.conflict' : 'mobile.openPhoto.local')}
            />
          </ActionNotices>
        </div>
      )}
    </>
  );
}

export function ReopenPhoto({ path, device, close }: { path: string; device?: DevicePhoto; close: () => void }) {
  const { t } = useTranslation();
  const [document, setDocument] = useState<OpenDocument | null>();
  useEffect(() => {
    let active = true;
    let opened: OpenDocument | null;
    // Let Strict Mode finish its mount check before requesting a working copy.
    queueMicrotask(async () => {
      if (!active) return;
      const source = device ? { device: path, name: device.name } : { path };
      opened = await invoke<OpenDocument | null>('mobile_open_document', source).catch(() => null);
      if (active) setDocument(opened);
      else if (opened) release(opened);
    });
    return () => {
      active = false;
      if (opened) release(opened);
    };
  }, [path, device]);
  const editing = !!document || (!!device && document !== null);
  useEffect(() => {
    if (editing) return;
    function back(event: Event) {
      event.preventDefault();
      close();
    }
    window.addEventListener('mobile-back', back);
    return () => window.removeEventListener('mobile-back', back);
  }, [close, editing]);
  if (editing)
    return (
      <DocumentEditor
        document={document ?? undefined}
        devicePath={device ? path : undefined}
        device={device}
        close={close}
      />
    );
  return (
    <div className="photo-screen z-20 grid place-content-center gap-4 text-center">
      {document === null ? (
        <p role="alert">{t('mobile.openFailed')}</p>
      ) : (
        <LoaderCircle className="mx-auto animate-spin" />
      )}
      <button className="min-h-touch text-accent" onClick={close}>
        {t('video.nesting.back')}
      </button>
    </div>
  );
}

export function OpenPhoto({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const [document, setDocument] = useState<OpenDocument>();
  const [files, setFiles] = useState<FolderPhoto[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!active) setBusy(false);
    return () => pending.current?.abort();
  }, [active]);

  async function pick(folder: boolean, name?: string) {
    if (busy) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setFailed(false);
    setFiles(undefined);
    try {
      if (folder) {
        const list = await invoke<FolderPhoto[] | null>('mobile_pick_edit_folder');
        if (list && !request.signal.aborted) setFiles(list);
      } else {
        const photo = await invoke<OpenDocument | null>('mobile_open_document', { name });
        if (photo) {
          if (request.signal.aborted) release(photo);
          else setDocument(photo);
        }
      }
    } catch {
      if (!request.signal.aborted) setFailed(true);
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      <div inert={!!document} className="[overflow-wrap:anywhere]">
        <p className="px-gutter pb-3 text-sm text-muted">{t('mobile.openPhoto.hint')}</p>
        <button className="menu-item" disabled={busy} onClick={() => void pick(false)}>
          <FileImage className="shrink-0" size={22} />
          <span className="flex-1">{t('mobile.openPhoto.choose')}</span>
          <ChevronRight className="shrink-0 text-muted rtl:rotate-180" size={18} />
        </button>
        <hr className="mx-gutter my-2 border-line" />
        <button
          className="menu-item"
          aria-label={t('mobile.openPhoto.folder')}
          disabled={busy}
          onClick={() => void pick(true)}
        >
          <FolderOpen className="shrink-0" size={22} />
          <span className="min-w-0 flex-1">
            {t('mobile.openPhoto.folder')}
            <small className="mt-0.5 block text-sm text-muted">{t('mobile.openPhoto.folderHint')}</small>
          </span>
          <ChevronRight className="shrink-0 text-muted rtl:rotate-180" size={18} />
        </button>
        {busy && <LoaderCircle aria-label={t('immich.settings.working')} className="mx-auto mt-8 animate-spin" />}
        {failed && (
          <p role="alert" className="p-gutter text-error">
            {t('mobile.openFailed')}
          </p>
        )}
      </div>
      {files && (
        <ActionMenu
          remote={false}
          title={t('mobile.openPhoto.folder')}
          name={t('mobile.openPhoto.folderHint')}
          close={() => setFiles(undefined)}
        >
          {files.length ? (
            files.map(({ name, path, sidecar }) => (
              <button key={name} className="menu-item px-0" onClick={() => void pick(false, name)}>
                <FolderThumbnail path={path} />
                <span className="min-w-0 flex-1 break-all" dir="auto">
                  {name}
                  {sidecar && <small className="block text-sm text-muted">{name + '.rrdata'}</small>}
                </span>
                <ChevronRight size={18} className="shrink-0 text-muted rtl:rotate-180" />
              </button>
            ))
          ) : (
            <p>{t('library.grid.emptyViews.all')}</p>
          )}
        </ActionMenu>
      )}
      {document && (
        <DocumentEditor
          document={document}
          close={() => {
            release(document);
            setDocument(undefined);
          }}
        />
      )}
    </>
  );
}
