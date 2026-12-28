import type { ReactNode } from 'react';
import type { Mask, MaskType } from '@rapidraw/types/masks';
import { formatMaskTypeName } from '@rapidraw/utils/maskNames';

export const row = 'tool-row px-3 py-2';
export const chip = 'mode-button flex items-center justify-center gap-2';

export function ToolSwitch({
  checked,
  onChange,
  disabled,
  children,
}: {
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onChange}
      className="group flex min-h-touch w-full items-center gap-2 text-start text-sm [overflow-wrap:anywhere]"
    >
      {children}
      <span className="ms-auto flex h-6 w-11 shrink-0 items-center rounded-full bg-control p-1 group-aria-checked:justify-end group-aria-checked:bg-muted">
        <span className="size-4 rounded-full bg-muted group-aria-checked:bg-canvas" />
      </span>
    </button>
  );
}

export function MaskTypePicker({ types, add }: { types: MaskType[]; add: (type: Mask) => void }) {
  return (
    <div className="grid grid-cols-3 gap-1 [overflow-wrap:anywhere]">
      {types.map(({ type, icon: Icon }) => (
        <button
          key={type}
          className="flex min-h-14 flex-col items-center justify-center gap-1 rounded-control bg-white/10 p-1 text-xs"
          onClick={() => add(type)}
        >
          <Icon size={20} />
          {formatMaskTypeName(type)}
        </button>
      ))}
    </div>
  );
}
