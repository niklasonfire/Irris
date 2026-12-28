import { mobileError } from './MobileDiagnostics';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Invokes } from '@rapidraw/types/invokes';
import type { Adjustments, Coord } from '@rapidraw/utils/adjustments';
import { getOrientedDimensions } from '@rapidraw/utils/cropUtils';
import { geometryKey } from '@rapidraw/utils/maskUtils';
import { imageCoordinates, parseWarpGrid, type WarpGrid } from '@rapidraw/utils/warpGrid';
import type { MobileImage } from './MobileTools';

export function useImageCoordinates(image: MobileImage, draft: Adjustments, uncropped = false) {
  const key = geometryKey(draft);
  const [result, setResult] = useState<{ key: string; grid: WarpGrid | null } | { key: string; error: string }>();
  useEffect(() => {
    let active = true;
    invoke<ArrayBuffer>(Invokes.WarpGrid, { jsAdjustments: JSON.parse(key) })
      .then((buffer) => {
        if (active) setResult({ key, grid: parseWarpGrid(buffer) });
      })
      .catch((error) => {
        if (active) setResult({ key, error: mobileError(error) });
      });
    return () => {
      active = false;
    };
  }, [key]);
  if (result?.key !== key) return;
  if ('error' in result) return result;
  const size = getOrientedDimensions(image.width, image.height, draft.orientationSteps);
  const crop = (!uncropped && draft.crop) || { x: 0, y: 0, ...size };
  const { mapScreenToUv, mapUvToScreen } = imageCoordinates(image, draft, size, result.grid);
  return {
    toImage: ({ x, y }: Coord, warped = false) =>
      mapScreenToUv(crop.x + x * crop.width, crop.y + y * crop.height, warped),
    toView: (uv: Coord, warped = false) => {
      const point = mapUvToScreen(uv, warped);
      return { x: (point.x - crop.x) / crop.width, y: (point.y - crop.y) / crop.height };
    },
  };
}
