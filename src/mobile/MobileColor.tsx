import { createPortal } from 'react-dom';
import { useCallback, useState } from 'react';
import { Blend, Contrast, Film, Pipette, Rainbow, RotateCcw } from 'lucide-react';
import Wheel from '@uiw/react-color-wheel';
import { useTranslation } from 'react-i18next';
import {
  getActiveTools,
  DetailsAdjustment,
  MonochromeFilm,
  type Adjustments,
  type ColorCalibration,
  type HueSatLum,
} from '@rapidraw/utils/adjustments';
import {
  HSL_MIXER_BANDS,
  MIXER_SWATCHES,
  MONOCHROME_FILTERS,
  MONOCHROME_TONINGS,
  type HslMixerBand,
} from '@rapidraw/utils/hslMixer';
import { activate, enabled, slider, type MobileTool, type Parameter, type ToolProps } from './MobileTools';
import { chip, row, ToolSwitch } from './ToolControls';

function parameter(
  label: Parameter['label'],
  read: Parameter['read'],
  write: Parameter['write'],
  min = -100,
  max = 100,
): Parameter {
  return { label, read, write, min, max, step: 1 };
}

const primaries = ['red', 'green', 'blue'] as const;
type Primary = (typeof primaries)[number];

function calibration(primary: Primary) {
  function control(key: keyof ColorCalibration, label: Parameter['label']) {
    return parameter(
      label,
      (a) => a.colorCalibration[key],
      (a, value) => ({ ...a, colorCalibration: { ...a.colorCalibration, [key]: value } }),
    );
  }
  return [
    control(`${primary}Hue`, 'adjustments.color.calibration.hue'),
    control(`${primary}Saturation`, 'adjustments.color.calibration.saturation'),
    control('shadowsTint', 'adjustments.color.calibration.tint'),
  ].map(enabled('colorCalibration'));
}

function Calibration({ setParameters }: ToolProps) {
  const { t } = useTranslation();
  const [selected, select] = useState<Primary>('red');
  return (
    <div className={row}>
      {primaries.map((color) => (
        <button
          key={color}
          className={chip}
          aria-pressed={selected === color}
          onClick={() => {
            select(color);
            setParameters(calibration(color));
          }}
        >
          <span className="size-4 shrink-0 rounded-full" style={{ background: MIXER_SWATCHES[`${color}s`].color }} />
          {t(`adjustments.color.calibration.colors.${color}`)}
        </button>
      ))}
    </div>
  );
}

const weights = [
  slider(DetailsAdjustment.NegativeRedWeight, 'adjustments.details.negativeRed', 0.5, 2, 0.01),
  slider(DetailsAdjustment.NegativeGreenWeight, 'adjustments.details.negativeGreen', 0.5, 2, 0.01),
  slider(DetailsAdjustment.NegativeBlueWeight, 'adjustments.details.negativeBlue', 0.5, 2, 0.01),
  slider(DetailsAdjustment.NegativeExposure, 'adjustments.details.negativeExposure', -2, 2, 0.05),
  slider(DetailsAdjustment.NegativeContrast, 'adjustments.details.negativeContrast', 0.5, 2.5, 0.05),
].map(enabled('negativeConversion'));

function negativeEnabled(a: Adjustments) {
  return a.negativeConversionEnabled && getActiveTools(a).negativeConversion !== false;
}

function Negative({ draft, setDraft, setParameters }: ToolProps) {
  const { t } = useTranslation();
  return (
    <div className={row}>
      <ToolSwitch
        checked={negativeEnabled(draft)}
        onChange={() => {
          const next = !negativeEnabled(draft);
          setDraft(activate({ ...draft, negativeConversionEnabled: next }, 'negativeConversion'));
          setParameters(next ? weights : []);
        }}
      >
        {t('adjustments.details.convertNegative')}
      </ToolSwitch>
    </div>
  );
}

const hslKeys = ['hue', 'saturation', 'luminance'] as const;

function mixer(band: HslMixerBand) {
  return hslKeys
    .map((key) =>
      parameter(
        `adjustments.color.${key}`,
        (a) => a.hsl[band][key],
        (a, value) => ({ ...a, hsl: { ...a.hsl, [band]: { ...a.hsl[band], [key]: value } } }),
      ),
    )
    .map(enabled('colorMixer'));
}

function Mixer({ setParameters, draft }: ToolProps) {
  const { t } = useTranslation();
  const [selected, select] = useState<HslMixerBand>('reds');
  return (
    <>
      <div className="editor-swatches">
        {HSL_MIXER_BANDS.map((band) => (
          <button
            key={band}
            aria-label={t(`adjustments.color.mixerColors.${band}`)}
            aria-pressed={selected === band}
            className="grid size-touch place-items-center rounded-full aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-white"
            onClick={() => {
              select(band);
              setParameters(mixer(band));
            }}
          >
            <span className="size-8 rounded-full" style={{ background: MIXER_SWATCHES[band].color }} />
          </button>
        ))}
      </div>
      <div className="px-2 pb-2 text-center text-sm">
        {t(`adjustments.color.mixerColors.${selected}`)} · <Values color={draft.hsl[selected]} />
      </div>
    </>
  );
}

function Values({ color }: { color: HueSatLum }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex flex-wrap gap-x-3 tabular-nums">
      {hslKeys.map((key) => (
        <span key={key}>
          {t(`adjustments.color.${key}`)} {Math.round(color[key])}
        </span>
      ))}
    </span>
  );
}

const tones = ['global', 'shadows', 'midtones', 'highlights'] as const;
type Tone = (typeof tones)[number];
function grade(a: Adjustments, tone: Tone, change: Partial<HueSatLum>) {
  return activate(
    { ...a, colorGrading: { ...a.colorGrading, [tone]: { ...a.colorGrading[tone], ...change } } },
    'colorGrading',
  );
}
function grading(tone: Tone) {
  return [
    ...hslKeys.map((key) =>
      parameter(
        `adjustments.color.${key}`,
        (a) => a.colorGrading[tone][key],
        (a, value) => grade(a, tone, { [key]: value }),
        key === 'luminance' ? -100 : 0,
        key === 'hue' ? 360 : 100,
      ),
    ),
    ...(['blending', 'balance'] as const)
      .map((key) =>
        parameter(
          `adjustments.color.grading.${key}`,
          (a) => a.colorGrading[key],
          (a, value) => ({ ...a, colorGrading: { ...a.colorGrading, [key]: value } }),
          key === 'balance' ? -100 : 0,
        ),
      )
      .map(enabled('colorGrading')),
  ];
}

function Grading({ toolbar, draft, setDraft, setParameters, setDragging }: ToolProps) {
  const { t } = useTranslation();
  const [selected, select] = useState<Tone>('global');
  const color = draft.colorGrading[selected];
  const [size, setSize] = useState(148);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setSize(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <>
      {toolbar &&
        createPortal(
          tones.map((tone, i) => (
            <button
              key={tone}
              className="icon-button"
              aria-label={t(`adjustments.color.grading.${tone}`)}
              aria-pressed={selected === tone}
              onClick={() => {
                select(tone);
                setParameters(grading(tone));
              }}
            >
              <span
                className="size-5 rounded-full border border-muted"
                style={{ background: ['linear-gradient(120deg, #fff, #161616)', '#1c1c1c', '#858585', '#eee'][i] }}
              />
            </button>
          )),
          toolbar,
        )}
      <div className="editor-surface">
        <div
          ref={measure}
          className="editor-instrument"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
          }}
          onLostPointerCapture={() => setDragging(false)}
        >
          <Wheel
            angle={0}
            width={size}
            height={size}
            color={{ h: color.hue, s: color.saturation, v: 100, a: 1 }}
            onChange={({ hsva }) => setDraft((a) => grade(a, selected, { hue: hsva.h, saturation: hsva.s }))}
          />
        </div>
      </div>
      <div className="editor-visual-side flex items-center justify-between text-sm">
        <span className="truncate ps-2 text-muted">{t(`adjustments.color.grading.${selected}`)}</span>
        <button
          aria-label={t('ui.colorWheel.reset')}
          className="icon-button"
          onClick={() => setDraft(grade(draft, selected, { hue: 0, saturation: 0, luminance: 0 }))}
        >
          <RotateCcw size={18} />
        </button>
      </div>
    </>
  );
}

const monoTabs = ['filter', 'mix', 'shadows', 'highlights'] as const;
type MonoTab = (typeof monoTabs)[number];
function monoParameters(tab: MonoTab) {
  if (tab === 'filter')
    return [
      slider('monochromeFilterHue', 'adjustments.color.monochrome.hue', 0, 360),
      slider('monochromeFilterStrength', 'adjustments.color.monochrome.strength', 0, 100),
    ].map(enabled('colorPresence'));
  if (tab === 'mix')
    return HSL_MIXER_BANDS.map((band) =>
      parameter(
        `adjustments.color.mixerColors.${band}`,
        (a) => a.monochromeMix[band],
        (a, value) => ({ ...a, monochromeMix: { ...a.monochromeMix, [band]: value } }),
      ),
    ).map(enabled('colorMixer'));
  const tone = tab === 'shadows' ? 'shadow' : 'highlight';
  function toning(key: keyof Adjustments['monochromeToning'], label: Parameter['label'], min: number, max: number) {
    return parameter(
      label,
      (a) => a.monochromeToning[key],
      (a, value) => ({ ...a, monochromeToning: { ...a.monochromeToning, [key]: value } }),
      min,
      max,
    );
  }
  return [
    toning(`${tone}Hue`, 'adjustments.color.monochrome.hue', 0, 360),
    toning(`${tone}Saturation`, 'adjustments.color.monochrome.saturation', 0, 100),
    toning('balance', 'adjustments.color.monochrome.balance', -100, 100),
  ].map(enabled('colorGrading'));
}

function monochromeEnabled(a: Adjustments) {
  return a.monochromeEnabled && getActiveTools(a).colorPresence !== false;
}

function colorTool(
  label: MobileTool['label'],
  Icon: MobileTool['Icon'],
  Panel: NonNullable<MobileTool['Panel']>,
  parameters: Parameter[],
): MobileTool {
  function ColorPanel(props: ToolProps) {
    const { t } = useTranslation();
    if (!monochromeEnabled(props.draft)) return <Panel {...props} />;
    return (
      <div className={row}>
        <span>{t('adjustments.color.monochrome.blackWhite')}</span>
        <button
          className={chip}
          onClick={() => {
            props.setDraft({ ...props.draft, monochromeEnabled: false });
            props.setParameters(parameters);
          }}
        >
          {t('editor.adjustments.sections.color')}
        </button>
      </div>
    );
  }
  return {
    label,
    Icon,
    visual: Panel === Grading,
    Panel: ColorPanel,
    parameters: (_, a) => (monochromeEnabled(a) ? [] : parameters),
  };
}

function Monochrome({ toolbar, draft, setDraft, setParameters }: ToolProps) {
  const { t } = useTranslation();
  const [selected, select] = useState<MonoTab>('filter');
  const active = monochromeEnabled(draft);
  return (
    <div>
      <div className={row}>
        <ToolSwitch
          checked={active}
          onChange={() => {
            setDraft(activate({ ...draft, monochromeEnabled: !active }, 'colorPresence'));
            setParameters(active ? [] : monoParameters(selected));
          }}
        >
          {t('adjustments.color.monochrome.blackWhite')}
        </ToolSwitch>
        {active &&
          toolbar &&
          createPortal(
            <select
              className="min-w-touch max-w-36 truncate rounded-control bg-control px-2 text-sm"
              aria-label={t('adjustments.color.monochrome.film')}
              value={draft.monochromeFilm}
              onChange={(event) => setDraft({ ...draft, monochromeFilm: event.target.value as MonochromeFilm })}
            >
              {Object.values(MonochromeFilm).map((film) => (
                <option key={film} value={film}>
                  {t(`adjustments.color.monochrome.films.${film}`)}
                </option>
              ))}
            </select>,
            toolbar,
          )}
      </div>
      {active && (
        <>
          <div className="grid grid-cols-2 gap-1 px-2 py-1 @min-[340px]:grid-cols-4">
            {monoTabs.map((tab) => (
              <button
                key={tab}
                className={chip + ' px-1'}
                aria-pressed={selected === tab}
                onClick={() => {
                  select(tab);
                  setParameters(monoParameters(tab));
                }}
              >
                {t(`adjustments.color.monochrome.${tab}`)}
              </button>
            ))}
          </div>
          {selected !== 'mix' && (
            <div className={selected === 'filter' ? 'editor-swatches' : row}>
              {selected === 'filter'
                ? MONOCHROME_FILTERS.map((f) => (
                    <button
                      key={f.name}
                      aria-label={t(`adjustments.color.monochrome.filters.${f.name}`)}
                      aria-pressed={
                        draft.monochromeFilterStrength === f.strength &&
                        (!f.strength || draft.monochromeFilterHue === f.hue)
                      }
                      className="grid size-touch place-items-center rounded-full aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-white"
                      onClick={() =>
                        setDraft({
                          ...draft,
                          monochromeFilterHue: f.strength ? f.hue : draft.monochromeFilterHue,
                          monochromeFilterStrength: f.strength,
                        })
                      }
                    >
                      <span className="size-7 rounded-full border border-line" style={{ background: f.color }} />
                    </button>
                  ))
                : MONOCHROME_TONINGS.map((preset) => (
                    <button
                      key={preset.name}
                      aria-pressed={Object.entries(preset.toning).every(
                        ([key, value]) =>
                          draft.monochromeToning[key as keyof Adjustments['monochromeToning']] === value,
                      )}
                      className={chip}
                      onClick={() =>
                        setDraft(
                          activate(
                            { ...draft, monochromeToning: { ...draft.monochromeToning, ...preset.toning } },
                            'colorGrading',
                          ),
                        )
                      }
                    >
                      <span className="size-4 shrink-0 rounded-full" style={{ background: preset.color }} />
                      {t(`adjustments.color.monochrome.tonings.${preset.name}`)}
                    </button>
                  ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export const colorTools: MobileTool[] = [
  {
    label: 'adjustments.color.monochrome.blackWhite',
    Icon: Contrast,
    Panel: Monochrome,
    parameters: (_, a) => (monochromeEnabled(a) ? monoParameters('filter') : []),
  },
  colorTool('adjustments.color.colorGrading', Blend, Grading, grading('global')),
  colorTool('adjustments.color.colorMixer', Rainbow, Mixer, mixer('reds')),
  colorTool('adjustments.color.calibration.title', Pipette, Calibration, calibration('red')),
];

export const negativeTool: MobileTool = {
  label: 'adjustments.details.negativeConversion',
  Icon: Film,
  Panel: Negative,
  parameters: (_, a) => (negativeEnabled(a) ? weights : []),
};
