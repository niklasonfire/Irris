import { invoke } from '@tauri-apps/api/core';
import { Album, Check, ChevronRight, CloudUpload, Minus } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlbumTargetPicker } from './AlbumPicker';
import { isDevicePath } from './DeviceAlbums';
import type { Album as AlbumEntry } from './albumMembership';
import { actionTarget, displayLocal, matchOriginal, type CatalogEvidence, type GalleryItem } from './gallery';
import { Thumbnail, type Photo } from './ImmichThumbnail';
import { forEachPhoto } from './immichMutations';
import { CopyChoice, eligibleCopies, MatchScreen } from './MatchInfo';
import { OverlapSummary, TransferSummary, useTransfers } from './OriginalUploads';
import {
  needsOriginalAccess,
  originalFiles,
  type SelectionOriginal,
  selectionName,
  type SelectionTools,
} from './SelectionTools';
import { overlap, type AlbumTarget } from './uploadQueue';

// Access may change while the confirmation sheet is open. The Android
// bridge verifies both the grant and the MediaStore version before and
// after hashing. A missing result is not permission to queue an upload.
async function verifyOriginals(originals: SelectionOriginal[], current: () => boolean, local?: SelectionTools) {
  const sources = originals.filter((file) => isDevicePath(file.path));
  for (let i = 0; i < sources.length; i += 32) {
    if (!current()) return false;
    const batch = sources.slice(i, i + 32);
    const devices = batch.map(({ path }) => local?.devices?.get(path));
    if (batch.some(({ path, checksum }, index) => !checksum || needsOriginalAccess(path, devices[index]))) return false;
    const hashes = await invoke<Record<string, string>>('mobile_device_checksums', {
      ids: devices.map((device) => device!.id),
      versions: devices.map((device) => device!.version),
    });
    if (batch.some(({ checksum }, index) => hashes[devices[index]!.id] !== checksum)) return false;
  }
  return true;
}

async function recheck(scope: string, offline: boolean, target: AlbumTarget, photos: Photo[], items: GalleryItem[]) {
  if (target.id) {
    const albums = await invoke<AlbumEntry[]>('mobile_immich_albums', { scope, offline });
    if (!albums.some((album) => album.id === target.id && album.editable && album.albumName === target.name))
      return false;
  }
  if (!offline) {
    // The read-only property request verifies ownership, trash state and
    // checksum on the live server. Omit the value to perform no mutation.
    await forEachPhoto(photos, async (photo) => {
      const current = await invoke<boolean>('mobile_immich_favorite', {
        scope,
        assetId: photo.id,
        checksum: photo.checksum,
      });
      if (typeof current !== 'boolean') throw Error('changed');
    });
  }
  const matches = items.flatMap((item) => (item.match?.checksum ? [item.match] : []));
  for (let i = 0; i < matches.length; i += 256) {
    const batch = matches.slice(i, i + 256);
    const evidence = await invoke<CatalogEvidence>('mobile_immich_matches', {
      scope,
      checksums: batch.map((m) => m.checksum),
      names: [],
    });
    for (const match of batch) {
      const current = matchOriginal(
        match.checksum,
        evidence.copies.filter((c) => c.checksum === match.checksum),
        evidence,
      );
      if (current.target?.id !== match.target?.id || current.blockedUpload !== match.blockedUpload) return false;
    }
  }
  return true;
}

export function MixedAlbum({
  scope,
  offline,
  photos,
  items,
  local,
  originals,
  target,
  choose,
  finish,
}: {
  scope: string;
  offline: boolean;
  photos: Photo[];
  items: GalleryItem[];
  local?: SelectionTools;
  originals: SelectionOriginal[];
  target: AlbumTarget | 'pick';
  choose: (target?: AlbumTarget | 'pick') => void;
  finish: () => void;
}) {
  const { t } = useTranslation();
  const { uploads, enqueue } = useTransfers();
  const close = () => choose();
  const paths = originals.map((file) => file.path);
  const plan = overlap(uploads?.jobs() ?? [], originals);
  const number = plan.added;
  const assets = [...new Set(photos.map((photo) => photo.id))];
  const total = assets.length + plan.added + plan.queued;
  const [choosing, setChoosing] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [changed, setChanged] = useState(false);
  const [accessLost, setAccessLost] = useState(false);
  const selection = JSON.stringify([scope, offline, assets, originals, plan.owners.map((job) => job.id), number]);
  const reviewed = useRef(selection);
  const revision = useRef(0);
  useLayoutEffect(() => {
    if (target === 'pick') {
      reviewed.current = selection;
      setChanged(false);
    }
    return () => {
      revision.current++;
    };
  }, [selection, target]);

  async function start(album: AlbumTarget) {
    if (saving || uploads?.scope !== scope) return;
    if (reviewed.current !== selection) {
      reviewed.current = selection;
      setChanged(true);
      return;
    }
    const consent = revision.current;
    const current = () => consent === revision.current;
    setSaving(true);
    setAccessLost(false);
    setChanged(false);
    try {
      if (!(await recheck(scope, offline, album, photos, items)) || !current()) {
        window.dispatchEvent(new CustomEvent('immich-preference', { detail: scope }));
        setChanged(true);
        return;
      }
      if (!(await verifyOriginals(originals, current, local).catch(() => false))) {
        if (current()) setAccessLost(true);
        return;
      }
      if (!current()) return;
      const accepted = await enqueue(paths, { album: { ...album, assets }, files: originalFiles(originals) });
      if (accepted) {
        close();
        finish();
      }
    } catch {
      setChanged(true);
    } finally {
      setSaving(false);
    }
  }
  if (target === 'pick') return <AlbumTargetPicker scope={scope} offline={offline} choose={choose} close={close} />;
  const choice = items.find((item) => item.key === choosing);
  const originalsByPath = new Set(paths);
  const eligible = items.filter((item) => !!actionTarget(item));
  const skipped = items.filter((item) => !actionTarget(item) && !originalsByPath.has(displayLocal(item)?.path ?? ''));
  const ambiguous = skipped.filter((item) => eligibleCopies(item.match).length > 0);
  function preview(item: GalleryItem) {
    const file = displayLocal(item);
    const photo = actionTarget(item) ?? item.remote;
    return (
      <span inert className="relative block size-11 shrink-0 overflow-hidden rounded-md bg-panel">
        {file && local?.tile ? local.tile(file) : photo && <Thumbnail scope={scope} offline={offline} photo={photo} />}
      </span>
    );
  }
  return (
    <MatchScreen
      title={t('mobile.transfers.destination')}
      subtitle={t('mobile.connection.mixedCount', { number: total, total: items.length })}
      close={close}
      footer={
        <>
          {accessLost && (
            <p role="alert" className="text-error">
              {t('mobile.device.original')}
            </p>
          )}
          {changed && (
            <p role="alert" className="text-error">
              {t('mobile.connection.recheck')}
            </p>
          )}
          <button
            className="primary-button w-full bg-marker font-semibold text-canvas disabled:opacity-45"
            disabled={
              saving ||
              uploads?.scope !== scope ||
              !!ambiguous.length ||
              originals.some((original) => !original.checksum)
            }
            onClick={() => void start(target)}
          >
            {t(number ? 'mobile.transfers.addToAlbum' : 'mobile.transfers.assignOnly', { number, total })}
          </button>
          <button className="min-h-touch" onClick={close}>
            {t('library.header.cancel')}
          </button>
        </>
      }
    >
      <div className="px-gutter py-2 text-[0.94rem]">
        <button className="flex min-h-14 w-full items-center gap-3 text-start" onClick={() => choose('pick')}>
          <Album className="shrink-0" />
          <span className="min-w-0 flex-1">{t('mobile.albumTarget.title', { name: target.name })}</span>
          <ChevronRight className="shrink-0" />
        </button>
        {ambiguous.map((item) => (
          <button
            key={item.key}
            aria-label={t('mobile.connection.ambiguous')}
            className="flex min-h-touch w-full items-center gap-3 py-2 text-start text-sm text-marker"
            onClick={() => setChoosing(item.key)}
          >
            {preview(item)}
            <span className="min-w-0 flex-1">
              {t('mobile.connection.ambiguous')}
              <small className="block truncate text-muted">{selectionName(item, local)}</small>
            </span>
            <ChevronRight className="shrink-0" size={16} />
          </button>
        ))}
        {plan.queued ? (
          <>
            <TransferSummary paths={paths} options={{ source: target.name, cover: plan.owners[0].cover }} />
            <OverlapSummary plan={plan} name={target.name} />
          </>
        ) : (
          <>
            <h3 className="flex items-center gap-2 py-2 font-semibold text-marker">
              <CloudUpload className="shrink-0" size={20} />
              {t('mobile.albumTarget.local', { number, total })}
            </h3>
            <div className="grid grid-cols-3 gap-1">
              {items
                .filter((item) => originalsByPath.has(displayLocal(item)?.path ?? ''))
                .map((item) => (
                  <div key={item.key} className="min-w-0">
                    {preview(item)}
                    <small className="mt-1 block truncate text-muted">{selectionName(item, local)}</small>
                  </div>
                ))}
            </div>
            <p className="mt-2 text-sm text-muted">
              {t(number === 1 ? 'mobile.albumTarget.original' : 'mobile.albumTarget.originals')}
            </p>
          </>
        )}
        <p className="my-3">
          {t(total === 1 ? 'mobile.albumTarget.one' : 'mobile.albumTarget.all', { total, name: target.name })}
        </p>
      </div>
      <div className={skipped.length ? 'grid grid-cols-2 divide-x divide-line' : ''}>
        {eligible.length > 0 && (
          <section>
            <h3 className="flex items-center gap-1 bg-green-400/10 px-gutter py-3 text-sm font-semibold text-green-200">
              <Check size={18} />
              {t('mobile.selection.inImmich', { number: eligible.length })}
            </h3>
            {eligible.map((item) => (
              <div key={item.key} className="flex items-center gap-3 px-gutter py-2 text-sm">
                {preview(item)}
                <span className="min-w-0">{selectionName(item, local)}</span>
              </div>
            ))}
          </section>
        )}
        {skipped.length > 0 && (
          <section>
            <h3 className="flex items-center gap-1 bg-panel px-2 py-3 text-sm font-semibold text-muted">
              <Minus size={18} />
              {t('mobile.connection.skipped')} · {skipped.length}
            </h3>
            {skipped.map((item) => (
              <div key={item.key} className="flex items-center gap-2 p-2 text-sm">
                {preview(item)}
                {t(
                  ambiguous.includes(item)
                    ? 'mobile.connection.ambiguous'
                    : item.remote
                      ? 'mobile.connection.readOnly'
                      : 'mobile.connection.checking',
                )}
              </div>
            ))}
          </section>
        )}
      </div>
      {choice?.match && <CopyChoice scope={scope} match={choice.match} close={() => setChoosing(undefined)} />}
    </MatchScreen>
  );
}
