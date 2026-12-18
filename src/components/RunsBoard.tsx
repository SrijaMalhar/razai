import { useState } from 'react';
import { activeRuns, deliveryTimes } from '@razai/core/runs';
import type { Snapshot } from '@razai/core/types';
import { ago, qtyLabel } from '../lib/format';
import { BundleTimeline } from './BundleTimeline';

const STATE: Record<string, string> = { RESERVED: 'Going to pick up', IN_TRANSIT: 'On the way', HANDED_OVER: 'Waiting for the shelter to confirm' };
const mins = (m?: number) => (m === undefined ? '–' : m < 1 ? 'under 1 min' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

/** Who is responsible for each delivery right now, how long deliveries are taking, and any bundle's full history. */
export function RunsBoard({ snapshot, openBundle }: { snapshot: Snapshot; openBundle?: string }) {
  const [open, setOpen] = useState<string | undefined>(openBundle);
  const [lookup, setLookup] = useState('');
  const runs = activeRuns(snapshot, new Date().toISOString());
  const times = deliveryTimes(snapshot.bundles);
  // Rush-test volunteers are not people; leave them out of the head count.
  const people = snapshot.volunteers.filter((v) => !v.id.startsWith('test-'));
  const riding = people.filter((v) => v.available !== false).length;
  const find = () => {
    const typed = lookup.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    const hit = snapshot.bundles.find((b) => b.id.toUpperCase().replace(/[^A-Z0-9]/g, '') === typed);
    setOpen(hit?.id ?? lookup.trim());
  };
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="card">
        <div className="section-title">Deliveries tonight</div>
        <div className="tiles">
          <div><b className="num">{times.verified}</b><span>confirmed by shelters</span></div>
          <div><b className="num">{mins(times.avgRideMin)}</b><span>average pickup to confirmed</span></div>
          <div><b className="num">{mins(times.avgClaimToVerifiedMin)}</b><span>average claim to confirmed</span></div>
          <div><b className="num">{mins(times.slowestRideMin)}</b><span>slowest pickup to confirmed</span></div>
          <div><b className="num">{riding}</b><span>volunteers who can ride now{people.length > riding ? `, ${people.length - riding} done for tonight` : ''}</span></div>
        </div>
        <div className="faint" style={{ marginTop: 6 }}>Only deliveries the shelter confirmed are counted.</div>
      </div>
      <div className="card">
        <div className="section-title">Who is carrying what</div>
        {!runs.length ? (
          <div className="faint">Nobody is on a run right now.</div>
        ) : (
          <table className="runs">
            <thead>
              <tr><th>Bundle</th><th>Volunteer</th><th>To</th><th>Status</th></tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.bundleId} className={r.overdue ? 'overdue' : ''}>
                  <td>
                    <button className="link" onClick={() => setOpen(r.bundleId)}>{r.bundleId}</button>
                    <div className="faint">{qtyLabel(r.item, r.qty)}</div>
                  </td>
                  <td>{r.volunteerName}</td>
                  <td>{r.shelterName.replace(/ shelter$/i, '')}</td>
                  <td>
                    {r.overdue ? <span className="pill high">Overdue</span> : STATE[r.state]}
                    <div className="faint">{ago(r.since)}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <form className="row" style={{ gap: 8, marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); if (lookup.trim()) find(); }}>
          <input className="input" placeholder="Label, e.g. B-7KQ2" value={lookup} onChange={(e) => setLookup(e.target.value)} aria-label="Bundle label" />
          <button className="btn small" type="submit">Show history</button>
        </form>
      </div>
      {open && <BundleTimeline key={open} bundleId={open} shelters={snapshot.shelters} volunteers={snapshot.volunteers} onClose={() => setOpen(undefined)} />}
    </div>
  );
}
