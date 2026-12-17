import { useState } from 'react';
import type { Bundle, CollectionPoint } from '@razai/core/types';
import { LabelSheet } from './LabelSheet';

/** Labels for everything still sitting at a desk, e.g. when a sheet got wet or the printer jammed. */
export function ReprintLabels({ bundles, points }: { bundles: Bundle[]; points: CollectionPoint[] }) {
  const [pointId, setPointId] = useState(points[0]?.id ?? '');
  const [open, setOpen] = useState(false);
  // Still at the desk: not yet claimed, or claimed but not picked up.
  const atDesk = bundles
    .filter((b) => b.pointId === pointId && (b.state === 'AVAILABLE' || b.state === 'RESERVED'))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

  return (
    <div className="col">
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field grow">
          Collection point
          <select value={pointId} onChange={(e) => setPointId(e.target.value)}>
            {points.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn ghost" disabled={!atDesk.length} onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide labels' : atDesk.length === 1 ? 'Show 1 label' : `Show ${atDesk.length} labels`}
        </button>
      </div>
      {!atDesk.length && <div className="faint">Nothing is waiting at this desk.</div>}
      {open && <LabelSheet bundles={atDesk} points={points} />}
    </div>
  );
}
