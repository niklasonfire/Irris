export function fitPreview(size: { width: number; height: number }, aspect: number, active: boolean) {
  const margin = active ? Math.min(16, size.height / 8) : 0;
  const width = Math.min(size.width, (size.height - 2 * margin) * aspect);
  const height = width / aspect;
  return { width, height, top: active ? margin : (size.height - height) / 2 };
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
