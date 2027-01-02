import { invoke } from '@tauri-apps/api/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionMenu } from './ImmichActionUI';

// The native cache lookup happens first. Only the exact request about to
// fetch original bytes can ask for metered access, even after a handover.
export function useOriginalDownload() {
  const { t } = useTranslation();
  const [name, setName] = useState<string>();
  const pending = useRef<((allow: boolean) => void) | undefined>(undefined);
  useLayoutEffect(() => () => pending.current?.(false), []);
  async function open<T>(
    name: string,
    args: { selection: object; requestId: string; scope: string; progress: unknown },
    signal?: AbortSignal,
  ): Promise<T> {
    try {
      return await invoke<T>('mobile_immich_open', args);
    } catch (reason) {
      if (reason !== 'metered' || signal?.aborted || pending.current) throw reason;
    }
    const accepted = await new Promise<boolean>((resolve) => {
      const canceled = () => decide(false);
      function decide(allow: boolean) {
        signal?.removeEventListener('abort', canceled);
        pending.current = undefined;
        setName(undefined);
        resolve(allow);
      }
      pending.current = decide;
      setName(name);
      signal?.addEventListener('abort', canceled);
    });
    if (!accepted || signal?.aborted) throw 'canceled';
    return invoke<T>('mobile_immich_open', { ...args, selection: { ...args.selection, allowMetered: true } });
  }
  return {
    open,
    dialog: name !== undefined && (
      <ActionMenu title={t('mobile.viewer.metered')} name={name} close={() => pending.current?.(false)}>
        <button className="primary-button bg-marker text-canvas" onClick={() => pending.current?.(true)}>
          {t('mobile.viewer.download')}
        </button>
        <button className="min-h-touch" onClick={() => pending.current?.(false)}>
          {t('modals.confirm.cancel')}
        </button>
      </ActionMenu>
    ),
  };
}
