import { invoke } from '@tauri-apps/api/core';
import { ChevronRight, FileImage, FolderOpen, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionFeedback, ActionMenu, ActionNotices } from './ImmichActionUI';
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

export function DocumentEditor({ document, close }: { document: OpenDocument; close: () => void }) {
  const { t } = useTranslation();
  const [notice, setNotice] = useState(document.conflict ? 'conflict' : !document.linked ? 'local' : '');
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  return (
    <>
      <MobileEditor
        path={document.path}
        exportPair
        onPersist={async () => {
          const linked = await invoke<boolean>('mobile_document_status', { path: document.path, persist: true }).catch(
            () => false,
          );
          setNotice(linked ? '' : document.linked || document.conflict ? 'conflict' : 'local');
        }}
        onClose={() => {
          release(document);
          close();
        }}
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

export function ReopenPhoto({ path, close }: { path: string; close: () => void }) {
  const { t } = useTranslation();
  const [document, setDocument] = useState<OpenDocument | null>();
  useEffect(() => {
    let active = true;
    void invoke<OpenDocument | null>('mobile_open_document', { path }).then(
      (photo) => {
        if (active) setDocument(photo);
        else if (photo) release(photo);
      },
      () => {
        if (active) setDocument(null);
      },
    );
    return () => {
      active = false;
    };
  }, [path]);
  useEffect(() => {
    if (document) return;
    function back(event: Event) {
      event.preventDefault();
      close();
    }
    window.addEventListener('mobile-back', back);
    return () => window.removeEventListener('mobile-back', back);
  }, [close, document]);
  if (document) return <DocumentEditor document={document} close={close} />;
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
      {document && <DocumentEditor document={document} close={() => setDocument(undefined)} />}
    </>
  );
}
