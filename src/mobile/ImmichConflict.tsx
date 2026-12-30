import { invoke } from '@tauri-apps/api/core';
import { LoaderCircle, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ResourceAlert } from './MobileResources';
import type { Adjustments } from '@rapidraw/utils/adjustments';
import { Invokes } from '@rapidraw/types/invokes';
import { adjustmentsFromMetadata } from '@rapidraw/utils/developDefaults';

interface Variant {
  device?: string;
  time: string;
  adjustments: unknown;
}
interface Comparison {
  path: string;
  token: string;
  local: Variant;
  remote: Variant;
}
interface Props {
  scope: string;
  assetId: string;
  close: () => void;
  resolved: () => void;
  error: (reason: unknown) => string;
}

export function syncError(reason: unknown) {
  switch (reason) {
    case 'forbidden':
    case 'unauthorized':
      return `mobile.connection.${reason}` as const;
    case 'storage':
      return 'mobile.editor.saveFailed';
    case 'conflict':
      return 'mobile.sync.conflict';
    case 'offline':
      return 'mobile.disconnected';
    case 'changed':
      return 'mobile.storage.localCopy';
    case 'queued':
      return 'mobile.queue.saved';
  }
}

export default function ImmichConflict({ scope, assetId, close, resolved, error }: Props) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [comparison, setComparison] = useState<{ token: string; variants: { url: string; label: string }[] }>();
  const [revision, setRevision] = useState(0);
  const [missing, setMissing] = useState<{ reference: string; adjustments: Adjustments }>();
  const [refresh, setRefresh] = useState(0);
  const [generate, setGenerate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  useLayoutEffect(() => {
    const target = dialog.current!;
    target.showModal();
    return () => target.close();
  }, []);
  useEffect(() => {
    let active = true;
    const urls: string[] = [];
    async function render() {
      const data = await invoke<Comparison>('mobile_immich_compare', { scope, assetId });
      const variants = [];
      for (const variant of [data.local, data.remote]) {
        if (!active) return;
        let jsAdjustments = adjustmentsFromMetadata(variant.adjustments);
        try {
          const prepared = await invoke<Adjustments | null>('mobile_check_resources', {
            path: data.path,
            adjustments: jsAdjustments,
            generate,
          });
          if (prepared) jsAdjustments = prepared;
        } catch (reason) {
          if (active) setMissing({ reference: String(reason), adjustments: jsAdjustments });
          return;
        }
        if (!active) return;
        const buffer = await invoke<ArrayBuffer>(Invokes.GeneratePreviewForPath, {
          path: data.path,
          jsAdjustments,
        });
        if (!active) return;
        const url = URL.createObjectURL(new Blob([buffer], { type: 'image/jpeg' }));
        urls.push(url);
        const image = new Image();
        image.src = url;
        await image.decode();
        const source = variant === data.local ? t('mobile.compare.device') : t('immich.section.title');
        const date = new Date(variant.time).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
        const label = [source, variant.device, date].filter(Boolean).join(' · ');
        variants.push({ url, label });
      }
      if (active) setComparison({ token: data.token, variants });
    }
    void render().catch(() => {
      if (active) setFailure(t('mobile.openFailed'));
    });
    return () => {
      active = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [scope, assetId, revision, refresh, generate, t, i18n.language]);

  async function choose(remote: boolean) {
    if (!comparison || saving) return;
    setSaving(true);
    setFailure('');
    try {
      await invoke('mobile_immich_resolve', {
        scope,
        assetId,
        token: comparison.token,
        remote,
        name: comparison.variants[remote ? 0 : 1].label,
      });
      resolved();
    } catch (reason) {
      if (reason === 'conflict') {
        setComparison(undefined);
        setRevision((value) => value + 1);
      } else setFailure(error(reason));
    } finally {
      setSaving(false);
    }
  }
  function dismiss(event: Event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!saving) close();
  }
  useEffect(() => {
    window.addEventListener('mobile-back', dismiss, true);
    return () => window.removeEventListener('mobile-back', dismiss, true);
  });
  return (
    <dialog
      ref={dialog}
      onCancel={(event) => dismiss(event.nativeEvent)}
      aria-labelledby={headingId}
      className="safe-area fixed inset-0 size-full max-h-none max-w-none bg-canvas text-ink"
    >
      <div className="flex h-full flex-col gap-3 px-gutter pb-4">
        <div className="screen-header -mx-gutter ps-gutter [overflow-wrap:anywhere]">
          <h2 id={headingId} className="grow py-2 text-sm">
            {revision ? t('mobile.compare.updated') : t('mobile.compare.choose')}
          </h2>
          <button
            disabled={saving}
            className="icon-button mt-1 self-start"
            onClick={close}
            aria-label={t('modals.confirm.cancel')}
          >
            <X />
          </button>
        </div>
        {failure && (
          <p role="alert" className="text-sm text-error">
            {failure}
          </p>
        )}
        {missing && (
          <ResourceAlert
            adjustments={missing.adjustments}
            generate={() => {
              setMissing(undefined);
              setGenerate(true);
              setRefresh((value) => value + 1);
            }}
            resources={{
              missing: [missing.reference],
              refresh: () => {
                setMissing(undefined);
                setRefresh((value) => value + 1);
              },
            }}
          />
        )}
        {comparison ? (
          <div className="grid min-h-0 flex-1 grid-rows-2 gap-3 landscape:grid-cols-2 landscape:grid-rows-1">
            {comparison.variants.map(({ url, label }, i) => (
              <button
                key={url}
                disabled={saving}
                className="flex min-h-touch flex-col items-center gap-2 rounded-control bg-sheet p-2 text-sm active:bg-control"
                onClick={() => void choose(i === 1)}
              >
                <img className="min-h-0 w-full flex-1 object-contain" src={url} alt="" />
                <span className="text-accent [overflow-wrap:anywhere]">{label}</span>
              </button>
            ))}
          </div>
        ) : (
          !failure && !missing && <LoaderCircle className="m-auto animate-spin text-accent" />
        )}
        {saving && <LoaderCircle className="mx-auto animate-spin text-accent" />}
      </div>
    </dialog>
  );
}
