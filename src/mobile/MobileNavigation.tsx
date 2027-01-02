import { open } from '@tauri-apps/plugin-shell';
import {
  ArrowLeft,
  ArrowUpDown,
  CircleHelp,
  CloudCheck,
  CloudOff,
  CloudUpload,
  FileImage,
  Info,
  Menu,
  Settings,
  X,
} from 'lucide-react';
import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Timeline } from './ImmichLibrary';
import type { UploadCard } from './uploadSource';

const destinations = {
  open: { title: 'mobile.menu.open', description: 'mobile.menu.openHint', Icon: FileImage },
  upload: { title: 'mobile.menu.upload', description: 'mobile.menu.uploadHint', Icon: CloudUpload },
  transfers: { title: 'mobile.menu.transfers', description: 'mobile.menu.transfersHint', Icon: ArrowUpDown },
  settings: { title: 'settings.title', description: 'mobile.menu.settingsHint', Icon: Settings },
  help: { title: 'mobile.menu.help', Icon: CircleHelp },
  about: { title: 'mobile.menu.about', Icon: Info },
} as const;

export type MenuPage = keyof typeof destinations | 'transfer' | 'account';

export const MobileNavigation = createContext<{
  openMenu: () => void;
  openPage: (page: MenuPage, card?: UploadCard) => void;
  notice: boolean;
} | null>(null);

export function LibraryHeader({ title, onBack }: { title: string; onBack?: () => void }) {
  const { t } = useTranslation();
  const navigation = useContext(MobileNavigation)!;
  const header = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const bar = header.current!;
    const scroller = bar.parentElement!;
    let previous = scroller.scrollTop;
    function scroll() {
      const top = scroller.scrollTop;
      bar.classList.toggle('shadow-sm', top > 0);
      if (top < 30 || top < previous - 9) {
        bar.dataset.hidden = 'false';
        previous = top;
      } else if (top > previous + 15) {
        bar.dataset.hidden = String(top >= bar.offsetHeight);
        previous = top;
      }
    }
    scroller.addEventListener('scroll', scroll, { passive: true });
    return () => scroller.removeEventListener('scroll', scroll);
  }, []);
  return (
    <header ref={header} className="library-header screen-header">
      {onBack && (
        <button className="icon-button" aria-label={t('video.nesting.back')} onClick={onBack}>
          <ArrowLeft size={23} className="rtl:rotate-180" />
        </button>
      )}
      <h1 className="min-w-0 flex-1 truncate font-bold">{title}</h1>
      <button
        className="icon-button relative"
        aria-label={t('mobile.menu.title')}
        aria-haspopup="dialog"
        onClick={navigation.openMenu}
      >
        <Menu size={23} />
        {navigation.notice && <span className="absolute top-2.5 end-2.5 size-2 rounded-full bg-marker" />}
      </button>
    </header>
  );
}

export function MenuScreen({
  page,
  hidden,
  back,
  children,
}: {
  page: MenuPage;
  hidden: boolean;
  back: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <section hidden={hidden} className="min-h-0 flex-1 overflow-y-auto">
      <LibraryHeader
        title={t(
          page === 'transfer'
            ? 'mobile.transfers.title'
            : page === 'account'
              ? 'immich.settings.title'
              : destinations[page].title,
        )}
        onBack={back}
      />
      {children}
    </section>
  );
}

export function AppMenu({
  timeline,
  update,
  pending,
  close,
}: {
  pending: number;
  timeline?: Timeline;
  update?: ReactNode;
  close: () => void;
}) {
  const { t } = useTranslation();
  const { openPage } = useContext(MobileNavigation)!;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const name = timeline?.userName || t('mobile.compare.device');
  const offline = timeline?.offline || timeline?.connectionError;
  return (
    <dialog
      ref={dialog}
      aria-label={t('mobile.menu.title')}
      className="safe-area fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-transparent text-ink backdrop:bg-black/60"
      onCancel={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="menu-drawer h-full overflow-y-auto overscroll-contain bg-panel pb-3 [overflow-wrap:anywhere]">
        <div className="screen-header ps-5 pe-1.5">
          <h2 className="flex-1 text-[1.0625rem] font-bold">{t('mobile.menu.title')}</h2>
          <button type="button" className="icon-button" aria-label={t('modals.collage.close')} onClick={close}>
            <X size={23} />
          </button>
        </div>
        <button
          type="button"
          className="flex w-full items-center gap-3 px-5 pt-2.5 pb-3 text-start"
          onClick={() => openPage('account')}
        >
          <span
            aria-hidden="true"
            className="grid size-11 shrink-0 place-items-center rounded-full bg-marker text-sm font-bold text-canvas"
          >
            {Array.from(name)[0]?.toLocaleUpperCase()}
          </span>
          <div className="min-w-0">
            <b dir="auto">{name}</b>
            <div className="flex items-center gap-1 text-sm text-muted">
              {timeline && !offline ? (
                <CloudCheck size={16} className="shrink-0 text-green-300" />
              ) : (
                <CloudOff size={16} className="shrink-0" />
              )}
              {t(!timeline ? 'mobile.menu.local' : offline ? 'immich.sync.offline' : 'mobile.menu.connected')}
            </div>
          </div>
        </button>
        {(Object.keys(destinations) as (keyof typeof destinations)[]).map((page) => {
          const entry = destinations[page];
          const title = t(entry.title);
          return (
            <div key={page}>
              {(page === 'open' || page === 'settings') && <hr className="mx-5 my-3 border-line" />}
              <button type="button" aria-label={title} className="menu-item" onClick={() => openPage(page)}>
                <entry.Icon size={23} className="shrink-0" />
                <span className="min-w-0 flex-1">
                  {title}
                  {'description' in entry && (
                    <small className="mt-0.5 block text-sm text-muted">
                      {page === 'transfers' && pending
                        ? t('mobile.transfers.pending', { number: pending })
                        : t(entry.description)}
                    </small>
                  )}
                </span>
                {page === 'transfers' && pending > 0 && <span className="text-marker">{pending}</span>}
                {page === 'about' && update && (
                  <span aria-label={t('library.splash.newVersionAvailable')} className="text-marker">
                    {update}
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>
    </dialog>
  );
}

export function Help() {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  return (
    <section className="settings-group">
      <h2>{t('video.timelapse.photos')}</h2>
      <p className="text-muted">{t('mobile.menu.selectionHint')}</p>
      <h2>{t('mobile.menu.upload')}</h2>
      <p className="text-muted">{t('mobile.menu.uploadHint')}</p>
      <h2>{t('mobile.menu.transfers')}</h2>
      <p className="text-muted">{t('mobile.menu.transfersHint')}</p>
      <button
        className="primary-button"
        onClick={() => {
          setFailed(false);
          void open('https://github.com/niklasonfire/Irris/issues/new').catch(() => setFailed(true));
        }}
      >
        {t('library.community.footerLinkText')}
      </button>
      {failed && (
        <p role="alert" className="text-error">
          {t('mobile.diagnostics.failed')}
        </p>
      )}
    </section>
  );
}
