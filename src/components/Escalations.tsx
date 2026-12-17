import type { Escalation } from '@razai/core/escalations';

export function Escalations({ items }: { items: Escalation[] }) {
  if (!items.length) return <div className="faint">Nothing needs you right now.</div>;
  return (
    <div>
      {items.slice(0, 8).map((e, i) => (
        <div key={`${e.kind}${e.bundleId ?? ''}${e.shelterId ?? ''}${i}`} className={`esc ${e.severity}`}>
          <div style={{ fontWeight: 650 }}>{e.title}</div>
          <div className="faint">{e.why}</div>
          <div className="action">Suggested: {e.action}</div>
        </div>
      ))}
    </div>
  );
}
