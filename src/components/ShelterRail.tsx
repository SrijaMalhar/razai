import type { Need, Shelter } from '@razai/core/types';
import type { Priority } from '@razai/core/priority';
import { ITEM_LABEL, ago } from '../lib/format';
import './gauge.css';

/** A small quilt patch: the ring fills solid as items arrive and stitched as they're on the way. */
export function QuiltGauge(props: { requested: number; received: number; pledged: number; label: string; tone: string; size?: number }) {
  const size = props.size ?? 46;
  const r = 17, C = 2 * Math.PI * r;
  const base = Math.max(1, props.requested);
  const got = Math.min(1, props.received / base);
  const coming = Math.min(1 - got, props.pledged / base);
  return (
    <svg className={`gauge ${props.tone}`} width={size} height={size} viewBox="0 0 44 44" aria-hidden>
      {props.tone === 'stale' && <circle cx="22" cy="22" r="21" className="g-frost" />}
      <circle cx="22" cy="22" r={r} className="g-track" />
      {props.tone === 'high' && !got && !coming && <circle cx="22" cy="22" r={r} className="g-empty" />}
      {got > 0 && <circle cx="22" cy="22" r={r} className="g-got" strokeDasharray={`${got * C} ${C}`} transform="rotate(-90 22 22)" />}
      {coming > 0 && <circle cx="22" cy="22" r={r} className="g-coming" strokeDasharray={`0 ${got * C} ${coming * C} ${C}`} transform="rotate(-90 22 22)" />}
      <text x="22" y="26.5" textAnchor="middle">{props.label}</text>
    </svg>
  );
}

/**
 * Every shelter, most urgent first, as one line each. Opening one shows each item it asked for and
 * why it ranks where it does, so the coordinator can explain a decision to anyone who asks.
 */
export function ShelterRail(props: {
  shelters: Shelter[];
  needs: Need[];
  priorities: Priority[];
  selected?: string;
  onSelect: (id: string | undefined) => void;
}) {
  const rows = props.shelters
    .map((s) => {
      const ns = props.needs.filter((n) => n.shelterId === s.id);
      const ps = props.priorities.filter((p) => p.shelterId === s.id).sort((a, b) => b.score - a.score);
      const top = ps.find((p) => p.score > 0);
      const stale = ps.some((p) => p.status === 'NEEDS_RECONFIRMATION');
      const missing = ns.reduce((t, n) => t + Math.max(0, n.remaining), 0);
      return { s, ns, ps, top, stale, missing };
    })
    .sort((a, b) => (b.top?.score ?? -1) - (a.top?.score ?? -1));

  return (
    <ol className="rail">
      {rows.map(({ s, ns, ps, top, stale, missing }) => {
        const tone = stale ? 'stale' : missing === 0 && ns.length ? 'met' : (top?.level.toLowerCase() ?? 'low');
        const open = props.selected === s.id;
        const requested = ns.reduce((t, n) => t + n.requested, 0);
        const received = ns.reduce((t, n) => t + n.received, 0);
        const pledged = ns.reduce((t, n) => t + n.pledged, 0);
        const staleNeed = ps.find((p) => p.status === 'NEEDS_RECONFIRMATION');
        const line = stale
          ? `Asked ${ago(ns.find((n) => n.item === staleNeed?.item)?.confirmedAt)}, not confirmed since. Counted at ${Math.round((staleNeed?.freshness ?? 0) * 100)}%.`
          : missing === 0
            ? 'Everything asked for has arrived and been confirmed.'
            : top?.reasons.slice(0, 2).join('. ') + '.';
        return (
          <li key={s.id} className={`rail-row ${tone} ${open ? 'open' : ''}`}>
            <button className="rail-head" aria-expanded={open} onClick={() => props.onSelect(open ? undefined : s.id)}>
              <QuiltGauge requested={requested} received={received} pledged={pledged} label={tone === 'met' ? '✓' : String(top?.score ?? '–')} tone={tone} />
              <span className="rail-text">
                <b>{s.name.replace(/ shelter$/, '')}</b>
                <span>{line}</span>
              </span>
            </button>
            {open && (
              <div className="rail-more">
                {ns.map((n) => {
                  const p = ps.find((x) => x.item === n.item);
                  return (
                    <div key={n.item} className="rail-item">
                      <div className="spread">
                        <span>{ITEM_LABEL[n.item]}</span>
                        <span className="faint">
                          {n.received} in, {n.pledged} coming, <b>{Math.max(0, n.remaining)} missing</b>
                        </span>
                      </div>
                      <div className="bar" aria-hidden>
                        <i className="received" style={{ width: `${(n.received / Math.max(1, n.requested)) * 100}%` }} />
                        <i className="pledged" style={{ width: `${(Math.max(0, n.pledged) / Math.max(1, n.requested)) * 100}%` }} />
                      </div>
                      {p && p.score > 0 && (
                        <div className="parts" aria-label={`Priority ${p.score} out of 100`}>
                          {p.parts.map((part) => (
                            <span key={part.key} title={`${part.points} of ${part.max}`}>
                              <i style={{ width: `${(part.points / part.max) * 100}%` }} />
                              {PART_LABEL[part.key] ?? part.key}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                <div className="faint">
                  {s.occupancy} of {s.capacity} beds taken{s.hasChildren ? ', children' : ''}
                  {s.hasElderly ? ', elderly' : ''}. {s.seeded ? 'Demo data.' : ''}
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

const PART_LABEL: Record<string, string> = {
  shortage: 'Shortage',
  cold: 'Cold tonight',
  vulnerable: 'Children or elderly',
  crowding: 'How full',
  distance: 'Close by',
};
