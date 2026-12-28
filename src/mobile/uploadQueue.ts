type Result = 'uploaded' | 'existing';
type Upload = (path: string, progress: (percent: number) => void) => Promise<Result>;

export type UploadItem = { path: string } & (
  { status: 'queued' | Result } | { status: 'uploading'; percent: number } | { status: 'failed'; error: unknown }
);

export function createUploadQueue(upload: Upload) {
  let rows: UploadItem[] = [];
  let running = false;
  const listeners = new Set<() => void>();

  function update(items: UploadItem[]) {
    rows = items;
    listeners.forEach((notify) => notify());
  }

  async function drain() {
    if (running) return;
    running = true;
    while (true) {
      const queued = rows.find((row) => row.status === 'queued');
      if (!queued) break;
      const { path } = queued;
      let current: UploadItem = queued;
      function replace(item: UploadItem) {
        const index = rows.indexOf(current);
        if (index < 0) return;
        current = item;
        update(rows.with(index, item));
      }
      replace({ path, status: 'uploading', percent: 0 });
      try {
        const status = await upload(path, (percent) => {
          if (current.status === 'uploading' && current.percent !== percent)
            replace({ path, status: 'uploading', percent });
        });
        replace({ path, status });
      } catch (error) {
        replace({ path, status: 'failed', error });
      }
    }
    running = false;
  }

  return {
    items: () => rows,
    clear: () => update([]),
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    retry(path: string) {
      if (!rows.some((row) => row.path === path && row.status === 'failed')) return;
      update([...rows.filter((row) => row.path !== path), { path, status: 'queued' }]);
      return drain();
    },
    add(paths: string[]) {
      const additions = new Set(paths);
      for (const row of rows) additions.delete(row.path);
      update([...rows, ...Array.from(additions, (path) => ({ path, status: 'queued' as const }))]);
      return drain();
    },
  };
}
