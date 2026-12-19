import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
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
// The donor page's public lookup: a Lambda function URL in the cloud, the local API otherwise.
const custom = (outputs?.custom ?? {}) as { donorLookupUrl?: string; labUrl?: string };
const lookupUrl = custom.donorLookupUrl ?? '/api/track';
// The public lab (#/lab): a Lambda function URL in the cloud, the local API otherwise.
const labUrl = custom.labUrl ?? '/api/lab';
// The landing and the replay don't need the app itself, so it loads only when someone opens #/app.
const LocalApp = lazy(() => import('./App').then((m) => ({ default: m.App })));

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
      lookupUrl={lookupUrl}
      labUrl={labUrl}
      app={
        <Suspense fallback={<div className="empty">Loading…</div>}>
          {outputs ? <CloudApp outputs={outputs} /> : <LocalApp />}
        </Suspense>
      }
    />
  </StrictMode>,
);
