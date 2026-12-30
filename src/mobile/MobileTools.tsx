import { detailTools } from './MobileDetails';
import { retouchTool } from './MobileRetouch';
import { effectTools } from './MobileEffects';
import { maskTool } from './MobileMasks';
import { curveTool } from './MobileCurves';
import type { ComponentType, Dispatch, SetStateAction } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { ParseKeys } from 'i18next';
import { getActiveTools, type Adjustments } from '@rapidraw/utils/adjustments';
import type { WhiteBalance } from '@rapidraw/utils/whiteBalance';
import { geometryTools } from './MobileGeometry';
import { colorTools, negativeTool } from './MobileColor';
import { balanceTools, lightTools } from './MobileLight';

export { exposureTool, AutoLight, LightHistory, looks } from './MobileLight';
export { useDetailPreview } from './MobileDetails';

export interface MobileImage {
  width: number;
  height: number;
  is_raw: boolean;
  as_shot_white_balance: WhiteBalance;
  has_camera_match: boolean;
  is_embedded_preview: boolean;
}

export type Stroke = (x: number, y: number, phase: 'move' | 'finish' | 'cancel') => void;

export interface ToolProps {
  stage: HTMLDivElement | null;
  // Portal targets let a mounted panel keep its local state when the drawer closes.
  primary: HTMLDivElement | null;
  toolbar: HTMLDivElement | null;
  startStroke: (event: React.PointerEvent, stroke: Stroke) => void;
  path: string;
  image: MobileImage;
  zoom: number;
  base: Adjustments;
  draft: Adjustments;
  setDraft: Dispatch<SetStateAction<Adjustments>>;
  refreshResources: () => void;
  setParameters: (parameters: Parameter[]) => void;
  setPending: (pending: boolean) => void;
  setDragging: (dragging: boolean) => void;
}

export interface Parameter {
  label: ParseKeys;
  min: number;
  max: number;
  step: number;
  unit?: string;
  scale?: { toPosition: (value: number) => number; fromPosition: (value: number) => number };
  read: (adjustments: Adjustments) => number;
  write: (adjustments: Adjustments, value: number) => Adjustments;
}

export interface MobileTool {
  label: ParseKeys;
  Icon: LucideIcon;
  parameters?: Parameter[] | ((image: MobileImage, base: Adjustments) => Parameter[]);
  compact?: boolean;
  visual?: boolean;
  uncropped?: boolean;
  requiresAi?: boolean;
  historyKind?: 'snapshot' | 'paste';
  Action?: ComponentType<ToolProps>;
  Panel?: ComponentType<ToolProps>;
  Overlay?: ComponentType<ToolProps>;
}

type NumberKey = { [K in keyof Adjustments]-?: Adjustments[K] extends number ? K : never }[keyof Adjustments];

export function slider(key: NumberKey, label: ParseKeys, min: number, max: number, step = 1): Parameter {
  return { label, min, max, step, read: (a) => a[key], write: (a, value) => ({ ...a, [key]: value }) };
}

export function activate(a: Adjustments, id: string) {
  const activeTools = getActiveTools(a);
  return activeTools[id] === false ? { ...a, activeTools: { ...activeTools, [id]: true } } : a;
}

export function enabled(id: string) {
  return (parameter: Parameter): Parameter => ({
    ...parameter,
    write: (a, value) => activate(parameter.write(a, value), id),
  });
}

// Desktop panel order, with the separate mobile tools beside their desktop controls.
export const tools: MobileTool[] = [
  ...lightTools,
  curveTool,
  ...balanceTools,
  ...colorTools,
  ...detailTools,
  negativeTool,
  ...effectTools,
  ...geometryTools,
  maskTool,
  retouchTool,
];

export const themes = [
  { title: 'mobile.editor.light', tools: [...lightTools, curveTool] },
  { title: 'editor.adjustments.sections.color', tools: [...balanceTools, ...colorTools, negativeTool] },
  { title: 'modals.lensCorrection.corrections', tools: [...geometryTools, maskTool, retouchTool] },
  { title: 'editor.adjustments.sections.details', tools: detailTools },
  { title: 'editor.adjustments.sections.effects', tools: effectTools },
] as const;
