import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Routes } from './Routes';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource/tiro-devanagari-hindi/devanagari-400.css';
import '@fontsource/tiro-devanagari-hindi/latin-400.css';
import './styles.css';

// amplify_outputs.json is written by Amplify when the AWS backend is deployed (or by `npx ampx sandbox`).
// Without it, the app runs in local mode against packages/local.
const found = import.meta.glob('../amplify_outputs.json', { eager: true, import: 'default' });
const outputs = Object.values(found)[0] as Record<string, unknown> | undefined;
const CloudApp = lazy(() => import('./CloudApp'));

// Production builds keep the app's own files on the phone (see pwa/sw.js), so it opens with no signal.
// Not in development, where Vite serves files that change on every save.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('[offline] service worker not registered', e));
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Routes
      app={
        outputs ? (
          <Suspense fallback={<div className="empty">Loading…</div>}>
            <CloudApp outputs={outputs} />
          </Suspense>
        ) : (
          <App />
        )
      }
    />
  </StrictMode>,
);
