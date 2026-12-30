interface Size {
  width: number;
  height: number;
}

export const fitView = { x: 0, y: 0, scale: 1 };

export function setPreviewAspect(image: HTMLImageElement) {
  const aspect = image.naturalWidth / image.naturalHeight;
  image.style.setProperty('--photo-aspect', String(aspect));
  return aspect;
}

export function fitPreview(size: Size, aspect: number) {
  const margin = Math.min(16, size.height / 8);
  const width = Math.min(size.width, (size.height - 2 * margin) * aspect);
  const height = width / aspect;
  return { width, height, top: (size.height - height) / 2 };
}

// Pan from the centre only on axes where the zoomed photo exceeds the viewport.
export function limitPreviewPan(size: Size, photo: Size, { x, y, scale }: typeof fitView) {
  const limitX = (photo.width * scale - size.width) / 2;
  const limitY = (photo.height * scale - size.height) / 2;
  return {
    scale,
    x: limitX > 0 ? Math.max(-limitX, Math.min(limitX, x)) : 0,
    y: limitY > 0 ? Math.max(-limitY, Math.min(limitY, y)) : 0,
  };
}

interface Range {
  min: number;
  max: number;
  step: number;
}

export const digits = (p: Range) => String(p.step).split('.')[1]?.length ?? 0;

export function steppedValue(value: number, p: Range) {
  const rounded = Number((Math.round(value / p.step) * p.step).toFixed(digits(p)));
  return Math.min(p.max, Math.max(p.min, rounded));
}

export function parseValue(text: string, p: Range) {
  const decimal = text.trim().replace(',', '.').replace('−', '-');
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(decimal)) return;
  const value = Number(decimal);
  if (value >= p.min && value <= p.max) return steppedValue(value, p);
}
