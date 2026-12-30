import { useLayoutEffect, useRef } from 'react';

// Grow a fixed set of islands by choosing among their unvisited neighbours.
// The same image keeps its reveal order even if the overlay remounts.
function revealOrder(width: number, height: number) {
  const visited = new Uint8Array(width * height);
  const frontier: number[] = [];
  const order: number[] = [];
  function add(x: number, y: number) {
    const index = y * width + x;
    if (x < 0 || x >= width || y < 0 || y >= height || visited[index]) return;
    visited[index] = 1;
    frontier.push(index);
  }

  for (const [x, y] of [
    [11, 10],
    [53, 13],
    [25, 32],
    [68, 42],
    [41, 57],
    [9, 70],
    [62, 73],
    [38, 24],
    [5, 46],
    [70, 6],
    [24, 54],
  ]) {
    add(Math.floor((x * width) / 80), Math.floor((y * height) / 80));
  }
  let seed = 8141;
  while (frontier.length) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const i = Math.floor((seed / 2 ** 32) * frontier.length);
    const index = frontier[i];
    frontier[i] = frontier[frontier.length - 1];
    frontier.pop();
    order.push(index);
    const x = index % width;
    const y = Math.floor(index / width);
    add(x - 1, y);
    add(x + 1, y);
    add(x, y - 1);
    add(x, y + 1);
  }
  return order;
}

// Each canvas pixel masks one tile of the original preview. Only clear new
// tiles as bytes arrive, leaving the full-resolution image underneath intact.
function cover(canvas: HTMLCanvasElement, image: HTMLImageElement) {
  const scale = 80 / Math.max(image.naturalWidth, image.naturalHeight);
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const { width, height } = canvas;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, width, height);
  const order = revealOrder(width, height);
  let shown = 0;
  return (percent: number) => {
    const end = Math.round((order.length * percent) / 100);
    while (shown < end) {
      const index = order[shown++];
      ctx.clearRect(index % width, Math.floor(index / width), 1, 1);
    }
  };
}

export default function PixelIslands({ image, progress }: { image: HTMLImageElement; progress: number | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const reveal = useRef<ReturnType<typeof cover>>(undefined);
  useLayoutEffect(() => {
    if (canvas.current) reveal.current = cover(canvas.current, image);
  }, [image]);
  useLayoutEffect(() => {
    reveal.current?.(progress ?? 0);
  }, [image, progress]);

  return (
    <canvas
      aria-hidden="true"
      ref={canvas}
      className="viewer-image"
      style={{
        imageRendering: 'pixelated',
        filter: 'saturate(36%) brightness(91%)',
        aspectRatio: String(image.naturalWidth / image.naturalHeight),
        objectFit: 'fill',
      }}
    />
  );
}
