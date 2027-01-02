import { ArrowLeft, CircleCheck } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ImageFile } from '@rapidraw/types/library';
import type { Photo } from './ImmichThumbnail';
import type { GalleryItem } from './gallery';

export interface Snapshot {
  sourceId: string;
  snapshotId: string;
  outputId: string | null;
  fingerprint: string;
  link: string | null;
  name: string;
}
export interface Stack {
  photos: Photo[];
  snapshots: Snapshot[];
}

// A version has a presentation identity separate from either source. An
// adjustment preview shares the underlying target. A virtual copy does not.
export interface Version extends Photo {
  kind: 'original' | 'project' | 'virtual' | 'independent' | 'output' | 'member';
  source: Photo;
  target?: Photo;
  local?: GalleryItem;
  frame?: Blob;
}
export interface VersionStack extends Stack {
  photos: Version[];
  outer: string;
  outerPath?: string;
  initial: string;
}

export function relatedFiles(
  items: GalleryItem[],
  file?: ImageFile,
  checksum?: string | null,
  hashes?: Record<string, string>,
) {
  const base = file?.path.split('?vc=')[0];
  return items.filter(({ local }) => {
    if (!local) return false;
    const path = local.path.split('?vc=')[0];
    return base === path || !!(checksum && hashes?.[path] === checksum);
  });
}

export function PreviewFrame({ frame }: { frame: Blob }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(frame);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [frame]);
  return url && <img className="size-full object-cover" alt="" src={url} />;
}

export function VersionPicker({
  stack,
  current,
  name,
  close,
  choose,
  thumbnail,
  restore,
}: {
  stack: VersionStack;
  current: string;
  name: string;
  close: () => void;
  choose: (version: Version) => void;
  thumbnail: (version: Version) => ReactNode;
  restore: (snapshot: Snapshot) => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="photo-screen absolute z-10 flex overflow-hidden text-start [overflow-wrap:anywhere]">
      <div className="screen-header">
        <button className="icon-button" aria-label={t('video.nesting.back')} onClick={close}>
          <ArrowLeft className="rtl:rotate-180" />
        </button>
        <div className="min-w-0">
          <h2 className="font-bold">{t('mobile.versions.title')}</h2>
          <p className="truncate text-sm text-muted">
            {name} · {t('mobile.versions.count', { number: stack.photos.length })}
          </p>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-xl p-gutter">
          <div className="grid grid-cols-2 gap-3">
            {stack.photos.map((version) => {
              const label = t(`mobile.versions.${version.kind}`);
              const distinct = version.kind !== 'member' && version.kind !== 'output';
              return (
                <button
                  className="relative flex min-w-0 flex-col overflow-hidden rounded-control border-2 border-line bg-panel text-start aria-pressed:border-marker"
                  key={version.id}
                  aria-pressed={version.id === current}
                  aria-label={distinct ? label + ' · ' + version.originalFileName : version.originalFileName}
                  onClick={() => choose(version)}
                >
                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-control">
                    {version.frame ? <PreviewFrame frame={version.frame} /> : thumbnail(version)}
                    {version.id === current && (
                      <CircleCheck size={24} className="absolute end-2 top-2 rounded-full bg-marker text-canvas" />
                    )}
                  </div>
                  <div className="w-full p-2.5">
                    <strong className="block leading-tight">{distinct ? label : version.originalFileName}</strong>
                    <span className="mt-1 block text-sm text-muted">{distinct ? version.originalFileName : label}</span>
                  </div>
                </button>
              );
            })}
          </div>
          <p className="my-4 text-sm text-muted">{t('mobile.versions.scope')}</p>
          {!!stack.snapshots.length && (
            <details>
              <summary className="min-h-touch py-3 text-accent">{t('editor.snapshots.title')}</summary>
              {stack.snapshots.map((snapshot) => (
                <button
                  key={snapshot.sourceId + snapshot.snapshotId}
                  className="block min-h-touch w-full text-start break-all"
                  onClick={() => restore(snapshot)}
                >
                  {stack.photos.find((p) => p.source.id === snapshot.sourceId)?.originalFileName} · {snapshot.name}
                </button>
              ))}
            </details>
          )}
        </div>
      </div>
    </section>
  );
}
