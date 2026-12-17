import type { Comparison, ModeResult } from '@razai/core/compare';
import type { Shelter } from '@razai/core/types';
import { useLive } from '../api/useLive';
import { ITEM_LABEL } from '../lib/format';

/** Same volunteers, same bundles, same needs: a group chat versus Razai. */
export function Compare({ shelters }: { shelters: Shelter[] }) {
  const { data, error } = useLive<Comparison>('compare');
  if (error) return <div className="error">{error.message}</div>;
  if (!data) return <div className="empty">Replaying…</div>;
  const name = (id: string) => shelters.find((s) => s.id === id)?.name.replace(/ shelter$/i, '') ?? id;
  const Col = ({ title, r, tone }: { title: string; r: ModeResult; tone: 'chat' | 'razai' }) => (
    <div className={`cmp-col ${tone}`}>
      <div className="cmp-title">{title}</div>
      <div className="cmp-big num">{r.metPct}%</div>
      <div className="faint">of tonight's need covered</div>
      <ul>
        <li><b className="num">{r.missed}</b> {r.missed === 1 ? 'need' : 'needs'} got nothing</li>
        <li><b className="num">{r.overDelivered}</b> items beyond what was asked</li>
        <li><b className="num">{r.wastedTrips}</b> wasted {r.wastedTrips === 1 ? 'trip' : 'trips'}</li>
      </ul>
      <div className="cmp-bars">
        {r.perNeed.map((n) => (
          <div key={`${n.shelterId}${n.item}`} className="cmp-bar" title={`${name(n.shelterId)}, ${ITEM_LABEL[n.item]}: ${n.delivered} of ${n.needed}`}>
            <span className="cmp-label">
              {name(n.shelterId)} · {ITEM_LABEL[n.item].toLowerCase()}
              {n.delivered > n.needed && <span className="cmp-over"> +{n.delivered - n.needed} extra</span>}
            </span>
            <span className="cmp-track">
              <span className="cmp-fill" style={{ width: `${Math.min(100, (n.delivered / n.needed) * 100)}%` }} />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
  return (
    <div className="card col">
      <div className="section-title">Group chat vs Razai</div>
      <p className="faint">
        The same {data.trips} volunteers carry the same bundles to tonight's needs. In the group chat, each goes to the nearer of the last two
        requests they saw for their item. In Razai, each takes the best run still open. This is a model of chat behaviour on the demo drive, not
        a field measurement.
      </p>
      <div className="cmp">
        <Col title="Group chat" r={data.chat} tone="chat" />
        <Col title="Razai" r={data.razai} tone="razai" />
      </div>
    </div>
  );
}
