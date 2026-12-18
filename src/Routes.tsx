import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { Landing } from './screens/Landing';

const DemoNight = lazy(() => import('./screens/DemoNight').then((m) => ({ default: m.DemoNight })));

type Route = 'landing' | 'demo' | 'app';

/** Hash routes, so the static host needs no rewrite rules: #/ landing, #/demo the recorded night, #/app the app. */
function current(): Route {
  const h = window.location.hash.replace(/^#\/?/, '');
  return h.startsWith('demo') ? 'demo' : h.startsWith('app') ? 'app' : 'landing';
}

export function Routes({ app }: { app: ReactNode }) {
  const [route, setRoute] = useState<Route>(current);
  useEffect(() => {
    const on = () => {
      setRoute(current());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const openApp = () => {
    window.location.hash = '#/app';
  };
  if (route === 'app') return <>{app}</>;
  return (
    <Suspense fallback={<div className="empty">Loading…</div>}>
      {route === 'demo' ? <DemoNight onOpenApp={openApp} /> : <Landing onOpenApp={openApp} />}
    </Suspense>
  );
}
