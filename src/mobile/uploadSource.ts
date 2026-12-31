import { invoke } from '@tauri-apps/api/core';

export type UploadSource = { tree: string; name: string; card: boolean };
export type SourceFile = { path: string; folder: string; name: string; size?: number };

export function pickUploadSource() {
  return invoke<UploadSource | null>('mobile_pick_upload_source');
}

export async function* sourceFiles({ tree }: UploadSource): AsyncGenerator<SourceFile[]> {
  const scan = crypto.randomUUID();
  let next = false;
  try {
    do {
      const page: { files: SourceFile[]; more: boolean } = await invoke('mobile_upload_files', { tree, scan, next });
      next = page.more;
      yield page.files;
    } while (next);
  } finally {
    if (next) await invoke('mobile_upload_files', { tree, scan, next, close: true }).catch(() => {});
  }
}

export async function sourceThumbnail(path: string) {
  const image = await invoke<string>('mobile_source_thumbnail', { path });
  return 'data:image/jpeg;base64,' + image;
}
