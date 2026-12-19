import type { FrostlinePlan, Outcome, Strategy } from '@razai/core/frostline';
import type { CollectionPoint, Shelter } from '@razai/core/types';
import { useLive } from '../api/useLive';
import { ITEM_LABEL, clock } from '../lib/format';

const TITLES: Record<Strategy, string> = {
  chat: 'Group chat',
  ranked: 'One run at a time',
  frostline: 'Frostline',
};

/** Where the night's planned runs land against each shelter's coldest hour. */
function Timeline({ plan, name }: { plan: FrostlinePlan; name: (id: string) => string }) {
  const rows = plan.shelters.filter((s) => plan.trips.some((t) => t.shelterId === s.shelterId));
  if (!rows.length) return null;
  const start = Date.parse(plan.now);
  const ends = [...plan.trips.map((t) => Date.parse(t.arriveAt)), ...rows.map((r) => (r.coldestAt ? Date.parse(r.coldestAt) : start))];
  const end = Math.max(start + 3_600_000, ...ends) + 20 * 60_000;
  const W = 340, L = 92, R = 8, RH = 26, top = 6;
  const H = top + rows.length * RH + 18;
  const x = (t: number) => L + ((t - start) / (end - start)) * (W - L - R);
  const hours: number[] = [];
  for (let t = Math.ceil(start / 3_600_000) * 3_600_000; t < end; t += 3_600_000) hours.push(t);
  const step = Math.max(1, Math.ceil(hours.length / 5));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="fl-time" role="img" aria-label="Planned arrivals against each shelter's coldest hour">
      {hours.map((t, i) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={top} y2={H - 16} className="fl-grid" />
          {i % step === 0 && <text x={x(t)} y={H - 4} textAnchor="middle" className="fl-tick">{clock(new Date(t).toISOString())}</text>}
        </g>
      ))}
      {rows.map((r, i) => {
        const y = top + i * RH + RH / 2;
        const cx = r.coldestAt ? x(Date.parse(r.coldestAt)) : undefined;
        return (
          <g key={r.shelterId}>
            <text x={0} y={y + 4} className="fl-name">{name(r.shelterId).slice(0, 15)}</text>
            <line x1={L} x2={W - R} y1={y} y2={y} className="fl-lane" />
            {cx !== undefined && (
              <>
                <rect x={cx} y={y - 9} width={Math.max(0, W - R - cx)} height={18} className="fl-after" />
                <line x1={cx} x2={cx} y1={y - 10} y2={y + 10} className="fl-coldest">
                  <title>{`Coldest at ${clock(r.coldestAt)}${r.coldestC !== undefined ? `, ${r.coldestC}°C` : ''}`}</title>
                </line>
              </>
            )}
            {plan.trips
              .filter((t) => t.shelterId === r.shelterId)
              .map((t) => (
                <circle key={t.bundleId} cx={x(Date.parse(t.arriveAt))} cy={y} r={3 + Math.min(4, t.qty / 5)} className={t.beforeColdest ? 'fl-in' : 'fl-late'}>
                  <title>{`${t.qty} ${ITEM_LABEL[t.item].toLowerCase()} from ${t.bundleId}, arrives ${clock(t.arriveAt)}`}</title>
                </circle>
              ))}
          </g>
        );
      })}
    </svg>
  );
}

function Col({ o, best }: { o: Outcome; best: boolean }) {
  return (
    <div className={`fl-col ${o.strategy}${best ? ' best' : ''}`}>
      <div className="cmp-title">{TITLES[o.strategy]}</div>
      <div className="cmp-big num">{Math.round(o.coveredPct)}%</div>
      <div className="faint">of tonight's cold covered</div>
      <ul>
        <li><b className="num">{o.beforeColdest}</b> items in before the coldest hour</li>
        <li><b className="num">{o.wastedTrips}</b> wasted {o.wastedTrips === 1 ? 'trip' : 'trips'}</li>
        {o.lastArrival && <li className="faint">last useful run in by {clock(o.lastArrival)}</li>}
      </ul>
    </div>
  );
}

/**
 * Frostline: the whole night planned at once against each shelter's coldest hour, and the same night played
 * as a group chat and as one run at a time, with the same riders and bundles.
 */
export function Frostline({ shelters, points }: { shelters: Shelter[]; points: CollectionPoint[] }) {
  const { data, error } = useLive<FrostlinePlan>('frostline');
  if (error) return <div className="error">{error.message}</div>;
  if (!data) return <div className="empty">Planning the night…</div>;
  const name = (id: string) => shelters.find((s) => s.id === id)?.name.replace(/ shelter$/i, '') ?? id;
  const desk = (id: string) => points.find((p) => p.id === id)?.name ?? id;
  const assumed = data.shelters.some((s) => s.source === 'assumed');
  const seeded = data.shelters.some((s) => s.source === 'seeded');
  const top = Math.max(...Object.values(data.outcomes).map((o) => o.coveredPct));
  return (
    <div className="card col frostline">
      <div className="section-title">Frostline: tonight against the cold</div>
      <p className="faint" style={{ margin: 0 }}>
        Every bundle at a desk and every shelter still short, planned at once. A run is worth more the more cold is still ahead when it
        arrives, so blankets reach the shelters that get coldest, soonest. {data.riders} {data.riders === 1 ? 'rider' : 'riders'} free right now.
      </p>
      {data.trips.length === 0 ? (
        <div className="empty">Nothing to plan: no bundle at a desk fits a shelter that is still short.</div>
      ) : (
        <>
          <div className={`fl-proof ${data.proven ? 'ok' : ''}`}>
            {data.proven
              ? `The best plan there is for these ${data.trips.length} runs: it reaches the bound that no plan of whole bundles can beat.`
              : `Within ${data.gapPct}% of the bound no plan of whole bundles can beat.`}
          </div>
          <div className="fl-cmp">
            {(['chat', 'ranked', 'frostline'] as Strategy[]).map((k) => (
              <Col key={k} o={data.outcomes[k]} best={data.outcomes[k].coveredPct === top} />
            ))}
          </div>
          <div>
            <div className="section-title">When each run lands</div>
            <Timeline plan={data} name={name} />
            <div className="fl-key faint">
              <span><i className="k-in" />arrives before the coldest hour</span>
              <span><i className="k-late" />after it</span>
              <span><i className="k-cold" />coldest hour</span>
            </div>
          </div>
          <div>
            <div className="section-title">Leave in this order</div>
            <ol className="fl-runs">
              {data.trips.slice(0, 8).map((t) => (
                <li key={t.bundleId}>
                  <span className="num">{clock(t.departAt)}</span>
                  <span>
                    <b>{t.qty} {ITEM_LABEL[t.item].toLowerCase()}</b> {desk(t.pointId)} to {name(t.shelterId)}
                  </span>
                  <span className={t.beforeColdest ? 'ok' : 'late'}>in by {clock(t.arriveAt)}</span>
                </li>
              ))}
            </ol>
            {data.trips.length > 8 && <div className="faint">and {data.trips.length - 8} more after these</div>}
            {data.waiting.length > 0 && (
              <div className="faint">{data.waiting.length} {data.waiting.length === 1 ? 'bundle waits' : 'bundles wait'} at the desk: no shelter still short can take them whole.</div>
            )}
          </div>
        </>
      )}
      <p className="faint" style={{ margin: 0, fontSize: 12 }}>
        Cold is degree-hours below 10°C from the {assumed ? 'assumed' : seeded ? 'seeded demo' : 'Open-Meteo hourly'} forecast; children,
        elderly residents and a freshly confirmed need weigh more. Group chat and one run at a time are models of those ways of working, run
        with the same riders and bundles. Volunteers see their planned run first; claiming it is the same transaction as any other.
      </p>
    </div>
  );
}
