import type { LedgerEvent, Shelter, Volunteer } from '@razai/core/types';
import { useLive } from '../api/useLive';
import { clock } from '../lib/format';
import { eventNamer } from '../lib/eventText';

/** Every step one bundle went through, oldest first, with the time between steps. Read straight from the ledger. */
export function BundleTimeline({ bundleId, shelters, volunteers, onClose }: { bundleId: string; shelters: Shelter[]; volunteers: Volunteer[]; onClose: () => void }) {
  const { data, error, loading } = useLive<LedgerEvent[]>('bundleHistory', { bundleId });
  const text = eventNamer(shelters, volunteers);
  const gap = (a: string, b: string) => {
    const m = Math.round((Date.parse(b) - Date.parse(a)) / 60_000);
    return m < 1 ? 'under a minute later' : m < 60 ? `${m} min later` : `${Math.floor(m / 60)} h ${m % 60} min later`;
  };
  return (
    <div className="card timeline">
      <div className="spread">
        <div className="section-title">Bundle {bundleId}: full history</div>
        <button className="btn small ghost" onClick={onClose}>Close</button>
      </div>
      {loading && !data ? (
        <div className="faint">Loading…</div>
      ) : error ? (
        <div className="error">{error.message}</div>
      ) : !data?.length ? (
        <div className="faint">No bundle with that label in this drive.</div>
      ) : (
        <ol className="steps">
          {data.map((e, i) => (
            <li key={e.id}>
              <time>{clock(e.at)}</time>
              <div>
                <div>{text(e)}</div>
                {i > 0 && <div className="faint">{gap(data[i - 1]!.at, e.at)}</div>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
