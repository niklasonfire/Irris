import { invoke } from '@tauri-apps/api/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { v4 as uuid } from 'uuid';
import type { SignIn } from './ImmichProfile';

interface Props {
  address: string;
  expectedScope?: string;
  busy: boolean;
  onConnect: (server: string, signIn: SignIn) => void;
  setWaiting: (waiting: boolean) => void;
}

export function OAuthButton({ address, expectedScope, busy, onConnect, setWaiting }: Props) {
  const { t } = useTranslation();
  const current = useRef<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [waiting, setPending] = useState(false);
  function pending(value: boolean) {
    setPending(value);
    setWaiting(value);
  }
  function cancel() {
    const attempt = current.current;
    if (!attempt) return;
    current.current = null;
    pending(false);
    void invoke('mobile_immich_oauth_start', { serverUrl: address, expectedScope, attempt, cancel: true }).catch(
      () => {},
    );
  }
  useLayoutEffect(() => {
    function back(event: Event) {
      if (!current.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    }
    window.addEventListener('mobile-back', back, true);
    return () => {
      window.removeEventListener('mobile-back', back, true);
      cancel();
    };
  }, [address, expectedScope]);
  async function begin() {
    if (current.current) return;
    setFailed(false);
    const attempt = uuid();
    current.current = attempt;
    pending(true);
    try {
      const completed = await invoke<boolean>('mobile_immich_oauth_start', {
        serverUrl: address,
        expectedScope,
        attempt,
        cancel: false,
      });
      if (current.current === attempt && completed) onConnect(address, { expectedScope, oauthAttempt: attempt });
    } catch {
      if (current.current === attempt) setFailed(true);
    } finally {
      if (current.current === attempt) {
        current.current = null;
        pending(false);
      }
    }
  }
  return (
    <>
      <button className="primary-button" type="button" disabled={busy && !waiting} onClick={waiting ? cancel : begin}>
        {t(waiting ? 'modals.confirm.cancel' : 'mobile.oauth.login')}
      </button>
      {failed && (
        <p role="alert" className="text-error">
          {t('immich.section.error')}
        </p>
      )}
    </>
  );
}
