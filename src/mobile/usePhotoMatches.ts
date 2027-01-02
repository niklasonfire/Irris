import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import type { CatalogEvidence } from './gallery';

const unchecked: CatalogEvidence = { complete: false, copies: [] };
const empty: string[] = [];

export function usePhotoMatches(
  timeline: { scope: string; sessionId?: string } | undefined,
  checksums: string[],
  names: string[] = empty,
) {
  const scope = timeline?.scope;
  const session = timeline?.sessionId;
  const [result, setResult] = useState<{ scope: string; session: string; evidence: CatalogEvidence }>();
  useEffect(() => {
    if (!scope || !session) return;
    let version = 0;
    async function refresh() {
      if (!scope || !session) return;
      const current = ++version;
      const copies = new Map<string, CatalogEvidence['copies'][number]>();
      const preferences: Record<string, string> = {};
      let complete = true;
      try {
        for (let i = 0; i < Math.max(checksums.length, names.length, 1); i += 256) {
          const evidence = await invoke<CatalogEvidence>('mobile_immich_matches', {
            scope,
            checksums: checksums.slice(i, i + 256),
            names: names.slice(i, i + 256),
          });
          if (version !== current || !Array.isArray(evidence?.copies)) return;
          complete &&= evidence.complete;
          for (const copy of evidence.copies) copies.set(copy.id, copy);
          Object.assign(preferences, evidence.preferences);
        }
        setResult({ scope, session, evidence: { complete, copies: [...copies.values()], preferences } });
      } catch {
        if (version === current) setResult(undefined);
      }
    }
    void refresh();
    window.addEventListener('immich-indexed', refresh);
    window.addEventListener('immich-moved', refresh);
    window.addEventListener('immich-preference', refresh);
    return () => {
      version++;
      window.removeEventListener('immich-indexed', refresh);
      window.removeEventListener('immich-moved', refresh);
      window.removeEventListener('immich-preference', refresh);
    };
  }, [scope, session, checksums, names]);
  if (!scope || !session) return;
  return result?.scope === scope && result.session === session ? result.evidence : unchecked;
}
