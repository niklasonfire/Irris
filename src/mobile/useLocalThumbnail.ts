import { useEffect, useState } from 'react';

// Limit outstanding native calls, skipping tiles that already scrolled away.
let pending = Promise.resolve();

export function useLocalThumbnail(id: string | undefined, load: (id: string) => Promise<string>, version?: string) {
  const [image, setImage] = useState<{ id: string; version?: string; src: string | null }>();
  useEffect(() => {
    if (!id) return;
    let active = true;
    pending = pending.then(async () => {
      if (!active) return;
      const src = await load(id).catch(() => null);
      if (active) setImage({ id, version, src });
    });
    return () => {
      active = false;
    };
  }, [id, load, version]);
  return image && image.id === id && image.version === version ? image.src : undefined;
}
