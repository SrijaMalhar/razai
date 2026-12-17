import type { Need, Shelter } from '@razai/core/types';
import type { Priority } from '@razai/core/priority';
import { ITEM_LABEL, ago } from '../lib/format';

const STATUS_LABEL = {
  VERIFIED: 'Verified need',
  NEEDS_RECONFIRMATION: 'Needs reconfirmation',
  PARTIALLY_FULFILLED: 'Partly fulfilled',
  FULFILLED: 'Fulfilled',
} as const;

export function PriorityList({ priorities, shelters, needs }: { priorities: Priority[]; shelters: Shelter[]; needs: Need[] }) {
  const shelterById = new Map(shelters.map((s) => [s.id, s]));
  if (!priorities.length) return <div className="empty">No shelter has asked for anything yet.</div>;
  return (
    <div>
      {priorities.map((p) => {
        const s = shelterById.get(p.shelterId);
        const n = needs.find((x) => x.shelterId === p.shelterId && x.item === p.item);
        if (!s || !n) return null;
        const total = Math.max(1, n.requested);
        const stale = p.status === 'NEEDS_RECONFIRMATION';
        return (
          <div key={`${p.shelterId}${p.item}`} className={`need ${stale ? 'stale' : ''}`}>
            <div className="spread">
              <div>
                <div className="need-title" style={{ fontWeight: 700 }}>{s.name}</div>
                <div className="faint">
                  {ITEM_LABEL[p.item]} · {n.received} received · {n.pledged} on the way · {Math.max(0, n.remaining)} missing
                </div>
              </div>
              <div className={`score ${p.score === 0 ? 'low' : p.level.toLowerCase()}`} title="Priority score out of 100">
                {p.score}
              </div>
            </div>
            <div className="bar" style={{ marginTop: 8 }} aria-hidden>
              <i className="received" style={{ width: `${(n.received / total) * 100}%` }} />
              <i className="pledged" style={{ width: `${(Math.max(0, n.pledged) / total) * 100}%` }} />
            </div>
            <div className="row" style={{ marginTop: 8, flexWrap: 'wrap' }}>
              {p.score > 0 && <span className={`pill ${p.level.toLowerCase()}`}>{p.level === 'HIGH' ? 'High' : p.level === 'MEDIUM' ? 'Medium' : 'Low'} priority</span>}
              <span className={`pill ${stale ? 'frost' : p.status === 'FULFILLED' ? 'ok' : ''}`}>{STATUS_LABEL[p.status]}</span>
              <span className="faint">confirmed {ago(n.confirmedAt)}</span>
              {s.seeded && <span className="pill demo">Demo data</span>}
            </div>
            {p.score > 0 && (
              <ul className="reasons">
                {p.reasons.slice(0, 4).map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
