import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import { App } from '@/app/App';
import { isDesktopRuntime } from '@/shared/api/config';
import '@/styles.css';

// В desktop-режиме Tauri использует собственный протокол ассетов, поэтому
// навигацию надёжнее хранить в hash, а не в History API.
const Router = isDesktopRuntime() ? HashRouter : BrowserRouter;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Router>
      <App />
    </Router>
  </StrictMode>,
);
