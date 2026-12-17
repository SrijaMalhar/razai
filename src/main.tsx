import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

// amplify_outputs.json is written by Amplify when the AWS backend is deployed (or by `npx ampx sandbox`).
// Without it, the app runs in local mode against packages/local.
const found = import.meta.glob('../amplify_outputs.json', { eager: true, import: 'default' });
const outputs = Object.values(found)[0] as Record<string, unknown> | undefined;
const CloudApp = lazy(() => import('./CloudApp'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {outputs ? (
      <Suspense fallback={<div className="empty">Loading…</div>}>
        <CloudApp outputs={outputs} />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
