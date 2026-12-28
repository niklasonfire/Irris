import { mobileError } from './MobileDiagnostics';
import type { AppSettings } from '@rapidraw/types/settings';
import { invoke } from '@tauri-apps/api/core';
import { v4 as uuid } from 'uuid';
import { Invokes } from '@rapidraw/types/invokes';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { Download } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSettingsStore } from '@rapidraw/store/useSettingsStore';

export function useModel(model: string) {
  const [revision, retry] = useState(0);
  const [status, setStatus] = useState<{ model: string; missing?: string }>();
  useEffect(() => {
    let active = true;
    invoke('mobile_model', { model, download: false }).then(
      () => {
        if (active) setStatus({ model });
      },
      (error) => {
        if (active)
          setStatus({
            model,
            missing: typeof error === 'string' && error.startsWith('ONNX · ') ? error : mobileError(error),
          });
      },
    );
    return () => {
      active = false;
    };
  }, [model, revision]);
  return {
    ready: status?.model === model && !status.missing,
    missing: status?.model === model ? status.missing : undefined,
    refresh: () => retry((v) => v + 1),
  };
}

export function ModelDownload({ model, refresh }: { model: string; refresh: () => void }) {
  const { t } = useTranslation();
  const free = useSettingsStore((s) => s.appSettings?.aiProvider === 'ai-free');
  const [progress, setProgress] = useState<string>();
  const [error, setError] = useState<string>();
  const task = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (task.current) void invoke(Invokes.CancelAiTask, { taskId: task.current }).catch(() => {});
      task.current = null;
    },
    [],
  );
  async function download() {
    const taskId = uuid();
    task.current = taskId;
    setProgress('');
    setError(undefined);
    let stop: UnlistenFn | undefined;
    try {
      stop = await listen<{ name: string; current: number; total: number }>(
        'ai-model-download-progress',
        ({ payload: { name, current, total } }) => {
          setProgress(name + ' ' + Math.round((current * 100) / total) + '%');
        },
      );
      if (task.current !== taskId) return;
      await invoke('mobile_model', { model, download: true, taskId });
      if (task.current === taskId) refresh();
    } catch (e) {
      setError(mobileError(e));
    } finally {
      stop?.();
      task.current = null;
      setProgress(undefined);
    }
  }
  if (free) return null;
  return (
    <>
      <button
        className="flex min-h-12 items-center gap-2 rounded-xl px-2 text-sm text-amber-200"
        disabled={progress !== undefined}
        onClick={download}
      >
        <Download size={18} />
        {progress === undefined
          ? t('library.jobs.kinds.modelDownload')
          : t('editor.masks.settings.aiModelDownloading') + progress}
      </button>
      {error && (
        <p role="alert" className="text-sm text-red-200 [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
    </>
  );
}

export function MobileAiSettings() {
  const { t } = useTranslation();
  const provider = useSettingsStore((s) => s.appSettings?.aiProvider);
  const address = useSettingsStore((s) => s.appSettings?.aiConnectorAddress);
  const [selected, select] = useState<string>();
  const [server, setServer] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const value = selected ?? provider ?? 'cpu';
  const host = server ?? address ?? '';
  async function save() {
    setSaving(true);
    setFailed(false);
    try {
      const latest = await invoke<AppSettings>(Invokes.LoadSettings);
      const settings = { ...latest, aiProvider: value, aiConnectorAddress: host.trim() };
      await invoke(Invokes.SaveSettings, { settings });
      useSettingsStore.getState().setAppSettings(settings);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="mx-auto max-w-md space-y-3 px-5 pb-6 text-sm">
      <h2 className="text-lg font-medium">{t('settings.processing.ai.title')}</h2>
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['cpu', 'cpu'],
            ['ai-connector', 'aiConnector'],
            ['ai-free', 'aiFree'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            disabled={saving}
            className="min-h-12 rounded-xl bg-white/10 px-3 aria-pressed:bg-amber-300 aria-pressed:text-black"
            aria-pressed={value === id}
            onClick={() => select(id)}
          >
            {t(`settings.processing.ai.providers.${label}`)}
          </button>
        ))}
      </div>
      {value === 'ai-connector' && (
        <label className="block">
          {t('settings.processing.ai.connector.address')}
          <input
            value={host}
            onChange={(event) => setServer(event.target.value)}
            disabled={saving}
            type="text"
            autoCapitalize="none"
            spellCheck={false}
            dir="ltr"
            className="mt-2 block min-h-12 w-full rounded-xl bg-white/10 px-3"
          />
        </label>
      )}
      {(selected !== undefined || server !== undefined) && (
        <button
          disabled={saving || (value === 'ai-connector' && !host.trim())}
          onClick={save}
          className="min-h-12 px-2 text-amber-200 disabled:opacity-40"
        >
          {t(value === provider && host.trim() === address ? 'immich.settings.saved' : 'immich.settings.save')}
        </button>
      )}
      {failed && (
        <p role="alert" className="text-red-200">
          {t('mobile.editor.saveFailed')}
        </p>
      )}
    </section>
  );
}
