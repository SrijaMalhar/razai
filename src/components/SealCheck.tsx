import { useState } from 'react';
import type { CustodyCheck } from '@razai/core/types';
import { useSession } from '../api/session';
import { RazaiApiError } from '../api/transport';
import { clock } from '../lib/format';

interface Audit {
  bundles: number;
  steps: number;
  unsealed: number;
  broken: CustodyCheck[];
  checkedAt: string;
}

/**
 * Next to "every item accounted for": re-check every bundle's chain of custody on demand. The balance says the
 * numbers add up now; this says nobody rewrote how they got there.
 */
export function SealCheck({ onOpenBundle }: { onOpenBundle?: (bundleId: string) => void }) {
  const { transport } = useSession();
  const [audit, setAudit] = useState<Audit>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setAudit(await transport.call<Audit>('auditCustody', {}));
    } catch (e) {
      setError(e instanceof RazaiApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const bad = audit && audit.broken.length > 0;
  return (
    <div className="seal-check">
      <button
        className={`verdict seal ${bad ? 'bad' : audit ? 'ok' : ''}`}
        onClick={run}
        disabled={busy}
        title="Re-check every bundle's chain of custody"
      >
        <SealIcon />
        {busy
          ? 'Checking seals…'
          : !audit
            ? 'Check every seal'
            : bad
              ? `${audit.broken.length} history ${audit.broken.length === 1 ? 'was' : 'were'} changed`
              : `${audit.steps} steps sealed, none changed`}
      </button>
      {error && <div className="seal-pop error">{error}</div>}
      {audit && (
        <div className={`seal-pop ${bad ? 'bad' : ''}`} role="status">
          {bad ? (
            <ul>
              {audit.broken.map((c) => (
                <li key={c.bundleId}>
                  <b>{c.bundleId}</b>: {c.problem}
                  {c.brokenAt ? ` (${clock(c.brokenAt)})` : ''}.{' '}
                  {onOpenBundle && (
                    <button className="linkish" onClick={() => onOpenBundle(c.bundleId)}>
                      Show its history
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <span>
              {audit.bundles} bundles checked at {clock(audit.checkedAt)}. Every step is hash-linked to the one before it, so an edit made
              straight in the database would show here.
              {audit.unsealed > 0 && ` ${audit.unsealed} logged before seals existed.`}
            </span>
          )}
          <button className="linkish" onClick={() => setAudit(undefined)} aria-label="Close">
            Close
          </button>
        </div>
      )}
    </div>
  );
}

function SealIcon() {
  // A wax-seal knot: a stitched ring round a dot.
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.2 1.6" />
      <circle cx="8" cy="8" r="2.4" fill="currentColor" />
    </svg>
  );
}
