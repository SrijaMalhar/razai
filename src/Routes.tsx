import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { Landing } from './screens/Landing';

const DemoNight = lazy(() => import('./screens/DemoNight').then((m) => ({ default: m.DemoNight })));
const Track = lazy(() => import('./screens/Track').then((m) => ({ default: m.Track })));
const Report = lazy(() => import('./screens/Report').then((m) => ({ default: m.Report })));

type Route = 'landing' | 'demo' | 'track' | 'report' | 'app';

/**
 * Hash routes, so the static host needs no rewrite rules: #/ landing, #/demo the recorded night,
 * #/track/<code> the donor page, #/report the night report, #/app the app.
 */
function current(): Route {
  const h = window.location.hash.replace(/^#\/?/, '');
  return h.startsWith('demo')
    ? 'demo'
    : h.startsWith('track')
      ? 'track'
      : h.startsWith('report')
        ? 'report'
        : h.startsWith('app')
          ? 'app'
          : 'landing';
}

function trackCode(): string | undefined {
  const m = /^#\/track\/(.+)$/.exec(window.location.hash);
  return m ? decodeURIComponent(m[1]!) : undefined;
}

export function Routes({ app, lookupUrl }: { app: ReactNode; lookupUrl: string }) {
  const [route, setRoute] = useState<Route>(current);
  const [code, setCode] = useState(trackCode);
  useEffect(() => {
    const on = () => {
      setRoute(current());
      setCode(trackCode());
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
      {route === 'demo' ? (
        <DemoNight onOpenApp={openApp} />
      ) : route === 'track' ? (
        <Track code={code} lookupUrl={lookupUrl} onOpenApp={openApp} />
      ) : route === 'report' ? (
        <Report lookupUrl={lookupUrl} onOpenApp={openApp} />
      ) : (
        <Landing onOpenApp={openApp} />
      )}
    </Suspense>
  );
}
