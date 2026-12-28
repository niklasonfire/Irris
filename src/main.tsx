import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@rapidraw/i18n';
import { installFrontendLogBridge } from '@rapidraw/utils/frontendLogBridge';
import { initDisplayScale } from '@rapidraw/utils/displayScale';
import './styles.css';

installFrontendLogBridge();
initDisplayScale();

async function start() {
  const { default: MobileApp } = await import('./mobile/MobileApp');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <MobileApp />
    </StrictMode>,
  );
}

void start();
