export function SettingSwitch({
  checked,
  onChange,
  title,
  hint,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  title: string;
  hint?: string;
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="group flex min-h-14 w-full items-center gap-3 px-3 py-3.5 text-start text-[0.94rem] [overflow-wrap:anywhere]"
    >
      <span className="min-w-0 flex-1">
        {title}
        {hint && <small className="mt-1 block text-sm text-muted">{hint}</small>}
      </span>
      <span className="flex h-[23px] w-[38px] shrink-0 rounded-full bg-[#5b5b5b] p-[3px] group-aria-checked:justify-end group-aria-checked:bg-marker">
        <span className="size-[17px] rounded-full bg-ink group-aria-checked:bg-canvas" />
      </span>
    </button>
  );
}
