export type Channel = 'stable' | 'preview';
export type Release = { code: number; preview: boolean; version: string; notes: string };

export function readChannel(saved: string | null): Channel {
  return saved === 'preview' ? 'preview' : 'stable';
}

export function selectUpdate(versions: Release[], installed: number, channel: Channel) {
  let latest: Release | undefined;
  for (const release of versions) {
    if (channel === 'stable' && release.preview) continue;
    if (release.code > (latest?.code ?? installed)) latest = release;
  }
  return latest;
}
