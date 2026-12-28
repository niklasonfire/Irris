import { invoke } from '@tauri-apps/api/core';
import { ArrowLeft, Copy, FileText, RefreshCw, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Switch from '@rapidraw/components/ui/Switch';
import i18n from 'i18next';
import { errorText, errorCause } from '@rapidraw/utils/errors';

export function mobileError(error: unknown) {
  void invoke('mobile_render_error', { detail: errorText(error) }).catch(() => {});
  return errorCause(error) ?? i18n.t('mobile.diagnostics.failed');
}

interface Report {
  enabled: boolean;
  text: string;
}

export default function MobileDiagnostics() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="flex min-h-12 items-center gap-3 rounded-xl bg-white/5 px-4 text-amber-200"
        onClick={() => setOpen(true)}
      >
        <FileText size={20} />
        {t('mobile.diagnostics.title')}
      </button>
      {open && <LogView close={() => setOpen(false)} />}
    </>
  );
}

function LogView({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'error' | 'copied'>();
  async function update(change: { enabled?: boolean; clear?: boolean } = {}) {
    setBusy(true);
    setStatus(undefined);
    try {
      setReport(await invoke<Report>('mobile_render_log', change));
    } catch {
      setStatus('error');
    } finally {
      setBusy(false);
    }
  }
  useLayoutEffect(() => {
    const target = dialog.current!;
    target.showModal();
    void update();
    function back(event: Event) {
      event.preventDefault();
      target.close();
    }
    window.addEventListener('mobile-back', back);
    return () => {
      window.removeEventListener('mobile-back', back);
      target.close();
    };
  }, []);
  const text = report?.text ?? '';
  async function copy() {
    try {
      await invoke('mobile_copy_log', { text });
      setStatus('copied');
    } catch {
      setStatus('error');
    }
  }
  return (
    <dialog
      ref={dialog}
      onClose={close}
      aria-label={t('mobile.diagnostics.title')}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-[#101113] text-zinc-50 backdrop:bg-black"
    >
      <div className="mx-auto flex h-full max-w-2xl flex-col gap-3 p-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label={t('modals.culling.close')}
            onClick={close}
            className="grid size-12 place-items-center"
          >
            <ArrowLeft className="rtl:rotate-180" />
          </button>
          <h2 className="flex-1 text-lg font-medium">{t('mobile.diagnostics.title')}</h2>
          <button
            type="button"
            className="grid size-12 place-items-center"
            disabled={busy}
            aria-label={t('settings.data.refresh')}
            onClick={() => void update()}
          >
            <RefreshCw size={20} />
          </button>
        </div>
        <Switch
          role="switch"
          checked={!!report?.enabled}
          label={t('mobile.diagnostics.record')}
          disabled={!report || busy}
          className="min-h-12 gap-3 rounded-2xl bg-white/5 px-4 text-start"
          trackClassName={report?.enabled ? 'bg-amber-300!' : 'bg-zinc-500!'}
          onChange={(enabled) => void update({ enabled })}
        />
        <textarea
          dir="ltr"
          readOnly
          aria-label={t('settings.data.storage.logs')}
          className="min-h-12 w-full flex-1 resize-none rounded-2xl bg-black/50 p-4 font-mono text-xs leading-relaxed select-text"
          placeholder={t('mobile.diagnostics.empty')}
          value={text}
        />
        {status && (
          <p role="status" className="text-center text-sm text-amber-200">
            {status === 'copied' ? t('editor.metadata.copied') : t('mobile.diagnostics.failed')}
          </p>
        )}
        <div className="flex flex-wrap justify-between gap-2">
          <button
            type="button"
            disabled={busy || !text}
            className="flex min-h-12 items-center gap-2 rounded-full px-4 disabled:opacity-40"
            onClick={() => void update({ clear: true })}
          >
            <Trash2 size={18} />
            {t('settings.data.clear')}
          </button>
          <button
            type="button"
            disabled={busy || !text}
            className="flex min-h-12 items-center gap-2 rounded-full bg-amber-300 px-5 font-medium text-black disabled:opacity-40"
            onClick={() => void copy()}
          >
            <Copy size={18} />
            {t('editor.metadata.copy')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
