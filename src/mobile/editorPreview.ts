interface Size {
  width: number;
  height: number;
}

export const fitView = { x: 0, y: 0, scale: 1 };

export function fitPreview(size: Size, aspect: number) {
  const margin = Math.min(16, size.height / 8);
  const width = Math.min(size.width, (size.height - 2 * margin) * aspect);
  const height = width / aspect;
  return { width, height, top: margin };
}

// Keep a zoomed photo within reach and return it to its top inset at fit.
export function limitPreviewPan(size: Size, photo: Size & { top: number }, { x, y, scale }: typeof fitView) {
  const limitX = Math.max(0, (photo.width * scale - size.width) / 2);
  const limitY = Math.max(0, (photo.height * scale - size.height) / 2);
  const offsetY = Math.min(((scale - 1) * photo.height) / 2, (size.height - photo.height) / 2 - photo.top);
  return {
    scale,
    x: Math.max(-limitX, Math.min(limitX, x)),
    y: Math.max(offsetY - limitY, Math.min(offsetY + limitY, y)),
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
