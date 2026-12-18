import { useEffect, useState } from 'react';
import type { Comparison, ModeResult } from '@razai/core/compare';
import type { Shelter } from '@razai/core/types';
import { useLive } from '../api/useLive';
import { ITEM_LABEL } from '../lib/format';

/** Same volunteers, same bundles, same needs: a group chat versus Razai. */
export function Compare({ shelters }: { shelters: Shelter[] }) {
  const { data, error } = useLive<Comparison>('compare');
  /** Trips shown so far while the night plays; undefined shows the end result. */
  const [frame, setFrame] = useState<number>();
  useEffect(() => {
    if (frame === undefined || !data) return;
    if (frame >= data.trips) {
      const done = setTimeout(() => setFrame(undefined), 1200);
      return () => clearTimeout(done);
    }
    const tick = setTimeout(() => setFrame(frame + 1), 450);
    return () => clearTimeout(tick);
  }, [frame, data]);
  if (error) return <div className="error">{error.message}</div>;
  if (!data) return <div className="empty">Replaying…</div>;
  /** The result after the first n trips, worked out from the trip log. */
  const upTo = (r: ModeResult, n: number): ModeResult => {
    const steps = r.steps.slice(0, n);
    const perNeed = r.perNeed.map((p) => ({
      ...p,
      delivered: steps.filter((x) => x.shelterId === p.shelterId && x.item === p.item).reduce((t, x) => t + x.qty, 0),
    }));
    const asked = perNeed.reduce((t, p) => t + p.needed, 0);
    const met = perNeed.reduce((t, p) => t + Math.min(p.delivered, p.needed), 0);
    return {
      ...r,
      perNeed,
      metPct: asked ? Math.round((met / asked) * 100) : 100,
      missed: perNeed.filter((p) => p.needed > 0 && p.delivered === 0).length,
      overDelivered: perNeed.reduce((t, p) => t + Math.max(0, p.delivered - p.needed), 0),
      wastedTrips: steps.filter((x) => x.wasted).length,
      kmRidden: Math.round(steps.reduce((t, x) => t + x.km, 0) * 10) / 10,
      kmWasted: Math.round(steps.filter((x) => x.wasted).reduce((t, x) => t + x.km, 0) * 10) / 10,
    };
  };
  const chat = frame === undefined ? data.chat : upTo(data.chat, frame);
  const razai = frame === undefined ? data.razai : upTo(data.razai, frame);
  const name = (id: string) => shelters.find((s) => s.id === id)?.name.replace(/ shelter$/i, '') ?? id;
  const Col = ({ title, r, tone }: { title: string; r: ModeResult; tone: 'chat' | 'razai' }) => (
    <div className={`cmp-col ${tone}`}>
      <div className="cmp-title">{title}</div>
      <div className="cmp-big num">{r.metPct}%</div>
      <div className="faint">of tonight's need covered</div>
      <ul>
        <li><b className="num">{r.missed}</b> {r.missed === 1 ? 'need' : 'needs'} got nothing</li>
        <li><b className="num">{r.overDelivered}</b> items beyond what was asked</li>
        <li><b className="num">{r.wastedTrips}</b> wasted {r.wastedTrips === 1 ? 'trip' : 'trips'}{r.kmWasted > 0 ? <>, <b className="num">{r.kmWasted}</b> km ridden for nothing</> : ''}</li>
        <li className="faint"><b className="num">{r.kmRidden}</b> km ridden in all</li>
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
      <div className="spread">
        <button className="btn small" disabled={frame !== undefined} onClick={() => setFrame(0)}>
          {frame === undefined ? 'Play the night' : `Trip ${Math.min(frame, data.trips)} of ${data.trips}`}
        </button>
        {frame !== undefined && <button className="btn small ghost" onClick={() => setFrame(undefined)}>Skip to the end</button>}
      </div>
      <div className="cmp">
        <Col title="Group chat" r={chat} tone="chat" />
        <Col title="Razai" r={razai} tone="razai" />
      </div>
    </div>
  );
}
