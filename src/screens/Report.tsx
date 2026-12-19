import { useEffect, useState } from 'react';
import type { NightReport } from '@razai/core/types';
import { QuiltGauge } from '../components/ShelterRail';
import { clock } from '../lib/format';
import './landing.css';
import './track.css';
import './report.css';

type Row = NightReport['shelters'][number];

const W = 720;
const H = 64;

/** One shared clock for every shelter's row, from the earliest delivery or forecast hour to the last forecast hour. */
function domain(r: NightReport): [number, number] {
  const times: number[] = [];
  for (const s of r.shelters) {
    for (const d of s.deliveries) times.push(Date.parse(d.at));
    for (const h of s.forecast?.hours ?? []) times.push(Date.parse(h.at));
  }
  if (!times.length) return [Date.parse(r.generatedAt) - 6 * 3_600_000, Date.parse(r.generatedAt) + 6 * 3_600_000];
  const hour = 3_600_000;
  return [Math.floor(Math.min(...times) / hour) * hour, Math.ceil(Math.max(...times) / hour) * hour];
}

/**
 * A shelter's night on one line: the cold as a band that darkens as it falls, the coldest hour marked, and a
 * knot for each confirmed delivery. Knots left of the mark got there before the worst of it.
 */
function NightLine({ s, span, temps: [lo, hi] }: { s: Row; span: [number, number]; temps: [number, number] }) {
  const x = (iso: string) => ((Date.parse(iso) - span[0]) / (span[1] - span[0])) * W;
  const hours = s.forecast?.hours ?? [];
  const y = (t: number) => 10 + ((t - lo) / (hi - lo || 1)) * (H - 26);
  const curve = hours.map((h, i) => `${i ? 'L' : 'M'}${x(h.at).toFixed(1)},${(H - y(h.tempC)).toFixed(1)}`).join(' ');
  // Deliveries within a quarter of an hour of each other share one knot, labelled with how many items.
  const knots: { at: string; qty: number }[] = [];
  for (const d of s.deliveries) {
    const last = knots[knots.length - 1];
    if (last && Date.parse(d.at) - Date.parse(last.at) < 15 * 60_000) last.qty += d.qty;
    else knots.push({ ...d });
  }
  const most = Math.max(1, ...knots.map((d) => d.qty));
  return (
    <div className="nl" role="img" aria-label={label(s)}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
        <line x1="0" x2={W} y1={H - 8} y2={H - 8} className="nl-base" />
        {curve && (
          <>
            <path d={`${curve} L${x(hours[hours.length - 1]!.at).toFixed(1)},${H - 8} L${x(hours[0]!.at).toFixed(1)},${H - 8} Z`} className="nl-cold" />
            <path d={curve} className="nl-curve" />
          </>
        )}
        {s.forecast && <line x1={x(s.forecast.coldestAt)} x2={x(s.forecast.coldestAt)} y1="2" y2={H - 8} className="nl-coldest" />}
      </svg>
      {s.forecast && (
        <span className="nl-cold-label" style={{ left: `${(x(s.forecast.coldestAt) / W) * 100}%` }}>
          {s.forecast.coldestC}°C
        </span>
      )}
      {/* Knots are HTML, not SVG, so they stay round however wide the line is drawn. */}
      {knots.map((d, i) => {
        const size = 22 + 14 * (d.qty / most);
        return (
          <i
            key={i}
            className={`nl-knot ${s.forecast && d.at >= s.forecast.coldestAt ? 'late' : ''}`}
            style={{ left: `${(x(d.at) / W) * 100}%`, width: size, height: size }}
            title={`${d.qty} items confirmed around ${clock(d.at)}`}
          >
            {d.qty}
          </i>
        );
      })}
    </div>
  );
}

function label(s: Row): string {
  const got = `${s.received} of ${s.asked} items confirmed`;
  if (!s.forecast) return `${s.name}: ${got}. Forecast unavailable.`;
  return `${s.name}: ${got}, ${s.beforeColdest ?? 0} before the coldest hour, ${s.forecast.coldestC}°C at ${clock(s.forecast.coldestAt)}.`;
}

/**
 * The public page for the morning after: what reached each shelter, and whether it got there before the cold
 * did. Counts and times only; the only names are shelters'. Anyone can open it, no sign-in.
 */
export function Report({ lookupUrl, onOpenApp }: { lookupUrl: string; onOpenApp: () => void }) {
  const [r, setR] = useState<NightReport>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const res = await fetch(`${lookupUrl}?report=night`);
        const body = (await res.json()) as { ok: boolean; result?: NightReport; error?: { message: string } };
        if (!live) return;
        if (body.ok && body.result) {
          setR(body.result);
          setError(undefined);
        } else setError(body.error?.message ?? 'Could not load the report.');
      } catch {
        if (live) setError('Could not reach Razai. Check your connection and try again.');
      }
    };
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [lookupUrl]);

  const span = r ? domain(r) : undefined;
  // One temperature scale for every row, so a colder shelter's line sits lower.
  const all = r?.shelters.flatMap((s) => s.forecast?.hours.map((h) => h.tempC) ?? []) ?? [];
  const temps: [number, number] = all.length ? [Math.min(...all) - 1, Math.max(...all) + 1] : [0, 12];
  const reached = r?.shelters.filter((s) => s.received > 0).length ?? 0;
  const ticks = span ? hourTicks(span) : [];

  return (
    <div className="lp report">
      <header className="lp-top">
        <a className="lp-brand" href="#/">
          <span className="lp-logo" aria-hidden />
          <b>Razai</b>
          <span className="lp-hi" lang="hi">रज़ाई</span>
        </a>
        <nav>
          <a href="#/demo">Watch a night</a>
          <a href="#/track">Track a donation</a>
          <button className="lp-link" onClick={onOpenApp}>Open Razai</button>
        </nav>
      </header>

      {error && <p className="tr-error" role="alert">{error}</p>}
      {!r && !error && <p className="lp-note">Loading tonight's report…</p>}
      {r && span && (
        <main className="rp">
          <section className="rp-head">
            <div className="tr-meta">
              <span>Night report, as of {clock(r.generatedAt)}</span>
              {r.seeded && <span className="pill demo">Demo data</span>}
            </div>
            <h1>
              {r.totals.verified} items reached {reached} {reached === 1 ? 'shelter' : 'shelters'} tonight, each one confirmed by the shelter that got it.
            </h1>
            <p className="lede">
              {r.beforeColdest.of > 0
                ? r.beforeColdest.items === r.beforeColdest.of
                  ? `All of them arrived before the coldest hour of the night at their shelter. `
                  : `${r.beforeColdest.items} of those ${r.beforeColdest.of} arrived before the coldest hour of the night at their shelter. `
                : ''}
              {r.totals.onTheWay > 0 ? `${r.totals.onTheWay} more are on the road now, and ` : ''}
              {r.totals.atDesks} are still at the collection desks. {r.needs.met} of {r.needs.total} asks are fully met.
            </p>
          </section>

          <section className="rp-lines" aria-label="Each shelter's night">
            <div className="rp-axis" aria-hidden>
              <span />
              <div className="rp-ticks">
                {ticks.map((t) => (
                  <span key={t} style={{ left: `${((t - span[0]) / (span[1] - span[0])) * 100}%` }}>
                    {clock(new Date(t).toISOString())}
                  </span>
                ))}
              </div>
            </div>
            {r.shelters.map((s) => (
              <div className="rp-row" key={s.id}>
                <div className="rp-who">
                  <QuiltGauge requested={s.asked} received={s.received} pledged={s.onTheWay} label={`${s.received}`} tone={s.received >= s.asked ? 'met' : 'high'} size={44} />
                  <div>
                    <b>{s.name}</b>
                    <span>
                      {s.received} of {s.asked} confirmed
                      {s.forecast ? `, coldest ${s.forecast.coldestC}°C at ${clock(s.forecast.coldestAt)}` : ', forecast unavailable'}
                    </span>
                  </div>
                </div>
                <NightLine s={s} span={span} temps={temps} />
              </div>
            ))}
            <ul className="tr-key rp-key" aria-hidden>
              <li><i className="k-knot" />Items confirmed at that time</li>
              <li><i className="k-cold" />Forecast cold: the lower the line, the colder</li>
              <li><i className="k-mark" />Coldest hour</li>
            </ul>
          </section>

          <section className="rp-foot">
            <p className={`tr-seal ${r.custody.broken ? 'bad' : ''}`}>
              {!r.custody.broken && <i className="knot" aria-hidden />}
              {r.custody.broken
                ? `${r.custody.broken} of ${r.custody.bundles} bundles have a history that was changed after it happened. The coordinator can see which.`
                : `All ${r.custody.steps} steps these ${r.custody.bundles} bundles took tonight are sealed, each to the one before, and were re-checked for this page. None was changed.`}
            </p>
            {r.custody.root && (
              <p className="rp-root">
                Tonight's root, over every sealed bundle: <code>{r.custody.root}</code>. Any donor's page can show, on their own phone, that their
                bundles lead to it.
              </p>
            )}
            <p className="lp-note">
              No names here except the shelters'. Who carried what, who received it and who gave it stay in the drive's own records.
              {r.shelters.some((s) => s.forecast?.source === 'seeded') ? ' The forecast on this page is seeded for the demo.' : ' Forecast from Open-Meteo.'}
            </p>
          </section>
        </main>
      )}
    </div>
  );
}

function hourTicks([a, b]: [number, number]): number[] {
  const hour = 3_600_000;
  const step = (b - a) / hour > 10 ? 3 * hour : 2 * hour;
  const out: number[] = [];
  // On the hour in India time (UTC+5:30), not in UTC.
  const ist = 330 * 60_000;
  for (let t = Math.ceil((a + ist) / step) * step - ist; t <= b; t += step) out.push(t);
  return out;
}
