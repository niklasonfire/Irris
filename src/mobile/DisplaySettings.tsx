import { Library, ScanEye, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

const views = ['photographic', 'compact', 'hybrid'] as const;
const animations = ['progress', 'focus', 'islands'] as const;
export type LibraryView = (typeof views)[number];
export type LoadingAnimation = (typeof animations)[number];

export function libraryView(): LibraryView {
  const saved = localStorage.getItem('irris.libraryView');
  return views.find((value) => value === saved) ?? 'hybrid';
}

export function loadingAnimation(): LoadingAnimation {
  const saved = localStorage.getItem('irris.loadingAnimation');
  return animations.find((value) => value === saved) ?? 'islands';
}

interface ChoiceProps<Value extends string> {
  preference: 'libraryView' | 'loadingAnimation';
  Icon: LucideIcon;
  options: readonly Value[];
  selected: Value;
  label: (option: Value) => string;
  hint: string;
  onChange: (choice: Value) => void;
}

function Choice<Value extends string>({
  preference,
  Icon,
  options,
  selected,
  label,
  hint,
  onChange,
}: ChoiceProps<Value>) {
  const { t } = useTranslation();
  const title = t(`mobile.${preference}.title`);
  return (
    <section className="settings-group">
      <h2>
        <Icon />
        {title}
      </h2>
      <div className="flex flex-wrap gap-2" role="group" aria-label={title}>
        {options.map((option) => (
          <button
            key={option}
            className="mode-button font-medium"
            aria-pressed={selected === option}
            onClick={() => {
              localStorage.setItem(`irris.${preference}`, option);
              onChange(option);
            }}
          >
            {label(option)}
          </button>
        ))}
      </div>
      <p className="text-sm text-muted" aria-live="polite">
        {hint}
      </p>
    </section>
  );
}

export function DisplaySettings({ view, setView }: { view: LibraryView; setView: (view: LibraryView) => void }) {
  const { t } = useTranslation();
  const [animation, setAnimation] = useState(loadingAnimation);
  return (
    <>
      <Choice
        preference="libraryView"
        Icon={Library}
        options={views}
        selected={view}
        label={(option) => t(`mobile.libraryView.${option}`)}
        hint={t(`mobile.libraryView.hint.${view}`)}
        onChange={setView}
      />
      <Choice
        preference="loadingAnimation"
        Icon={ScanEye}
        options={animations}
        selected={animation}
        label={(option) => t(`mobile.loadingAnimation.${option}`)}
        hint={t(`mobile.loadingAnimation.hint.${animation}`)}
        onChange={setAnimation}
      />
    </>
  );
}
