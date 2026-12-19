import { useState } from 'react';
import type { LabBooks, LabReport, LabTap } from '@razai/core/lab';
import './landing.css';
import './lab.css';

type State = { kind: 'idle' } | { kind: 'running' } | { kind: 'done'; r: LabReport } | { kind: 'error'; message: string };

const SIZES = [250, 500, 1000] as const;
const n = (x: number) => x.toLocaleString('en-IN');

/**
 * "Try to break it": the hard part of a drive night, run on demand against the real backend. One press, and the page
 * shows what came back: 250, 500 or 1,000 taps on one bundle (and the same taps without a transaction), claims on a shelter that is
 * already covered, a need dropping mid-ride with the re-route coming back from the table's stream, and the books after
 * each step. Nothing on this page is animated from made-up numbers: every figure is from the run.
 */
export function Lab({ labUrl, onOpenApp }: { labUrl: string; onOpenApp: () => void }) {
  const cloud = /^https?:/.test(labUrl);
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [size, setSize] = useState<number>(SIZES[0]);

  const run = async () => {
    setState({ kind: 'running' });
    try {
      const res = await fetch(`${labUrl}?volunteers=${size}`, { method: 'POST' });
      const body = (await res.json()) as { ok: boolean; result?: LabReport; error?: { message: string } };
      if (!body.ok || !body.result) throw new Error(body.error?.message ?? `The lab answered ${res.status}`);
      setState({ kind: 'done', r: body.result });
    } catch (e) {
      setState({ kind: 'error', message: (e as Error).message === 'Failed to fetch' ? 'Could not reach the lab. Check your connection and try again.' : (e as Error).message });
    }
  };
  const r = state.kind === 'done' ? state.r : undefined;

  return (
    <div className="lp lab">
      <header className="lp-top">
        <a className="lp-brand" href="#/">
          <span className="lp-logo" aria-hidden />
          <b>Razai</b>
          <span className="lp-hi" lang="hi">रज़ाई</span>
        </a>
        <nav>
          <a href="#/demo">Watch a night</a>
          <a href="#/report">Tonight's report</a>
          <button className="lp-link" onClick={onOpenApp}>Open Razai</button>
        </nav>
      </header>

      <main>
        <section className="lb-hero">
          <p className="lb-where">{cloud ? 'Runs on the live Razai backend: AWS Lambda and DynamoDB in Sydney' : 'Local mode: runs against DynamoDB Local on this machine'}</p>
          <h1>Try to break it.</h1>
          <p className="lede">
            {n(size)} volunteers tap Claim on the same bundle of blankets at the same instant. One in ten then grab runs for a shelter
            that is almost covered. Then the shelter's need drops while riders are on the road. One press runs all of it against the
            real database, in a sandbox drive of its own that is deleted afterwards.
          </p>
          <div className="lp-cta">
            <div className="lb-size" role="radiogroup" aria-label="How many volunteers">
              {SIZES.map((x) => (
                <button key={x} role="radio" aria-checked={size === x} className={size === x ? 'on' : ''} onClick={() => setSize(x)} disabled={state.kind === 'running'}>
                  {n(x)}
                </button>
              ))}
              <span>volunteers</span>
            </div>
            <button className="lp-btn main" onClick={run} disabled={state.kind === 'running'} aria-describedby="lb-status">
              {state.kind === 'running' ? 'Running…' : r ? 'Run it again' : cloud ? 'Run it on AWS' : 'Run it locally'}
            </button>
          </div>
          <p className="lp-note" id="lb-status" role="status">
            {state.kind === 'running'
              ? `${n(size)} claims are racing. This takes a few seconds.`
              : state.kind === 'error'
                ? <span className="lb-error">{state.message}</span>
                : r
                  ? `Finished in ${(r.ms / 1000).toFixed(1)} s, sandbox deleted (${r.cleanup.deleted} records).`
                  : 'Nothing below is made up: every number on this page comes back from the run.'}
          </p>
        </section>

        <Race r={r} running={state.kind === 'running'} size={r?.volunteers ?? size} />
        <Checks r={r} />
        <Reroute r={r} />
        <Books r={r} />

        {r && (
          <p className="lb-proof">
            {r.ranOn === 'aws'
              ? `Ran on AWS Lambda in ${r.region ?? 'the cloud'}, request ${r.requestId?.slice(0, 8) ?? 'unknown'}, sandbox drive LAB-${r.runId}. `
              : `Ran in local mode against DynamoDB Local, sandbox drive LAB-${r.runId}. `}
            The code is <code>packages/core/src/lab.ts</code>, and the claim it calls is the same one the volunteer app uses.
          </p>
        )}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------- 1. every volunteer taps the same bundle

function Race({ r, running, size }: { r?: LabReport; running: boolean; size: number }) {
  const taps = r?.race.taps ?? [];
  const naive = r?.race.naive;
  const unsettled = taps.filter((t) => t.outcome === 'BUSY_RETRY' || t.outcome === 'ERROR').length;
  return (
    <section className="lb-step" aria-labelledby="lb-race">
      <div className="lb-step-text">
        <h2 id="lb-race">{n(size)} taps, one bundle</h2>
        {r ? (
          <p>
            <b>{r.race.winner}</b> got it. The other {n(taps.length - 1)} were each told “{r.race.winner} got it first.” {n(r.race.stoppedByTransaction)} of
            them had read the bundle as free; the transaction's condition stopped their write.{' '}
            {r.race.sawItTaken ? `${n(r.race.sawItTaken)} saw it was already taken.` : 'Not one had seen it taken before writing.'}
            {r.race.retapped ? ` ${n(r.race.retapped)} were first told “Lots of claims at once. Tap again.” and did.` : ''}
            {unsettled ? ` ${n(unsettled)} were still being told to tap again after three tries.` : ''} Half of the claims finished within {r.race.claimMs.p50} ms, the slowest in {r.race.claimMs.max} ms.
          </p>
        ) : (
          <p>Every tap is one DynamoDB transaction. Exactly one can win. Everyone else should hear who did, straight away.</p>
        )}
      </div>
      <div className="lb-duel">
        <figure>
          <Grid
            size={size}
            taps={taps}
            running={running}
            tone={(t) => (t.outcome === 'GOT_IT' ? 'won' : t.stage === 'transaction' ? 'stopped' : t.outcome === 'BUNDLE_TAKEN' ? 'saw' : 'busy')}
          />
          <figcaption>
            <b>With Razai</b>
            {r ? ` 1 phone told “yours”, ${n(taps.length - 1)} told who got it` : ' One claim, one transaction'}
          </figcaption>
          <ul className="lb-key" aria-hidden>
            <li><i className="won" />Got it</li>
            <li><i className="stopped" />Stopped by the transaction</li>
            <li><i className="saw" />Saw it was taken</li>
          </ul>
        </figure>
        <figure>
          <Grid
            size={size}
            taps={naive ? taps.map((t, i) => ({ ...t, outcome: i < naive.toldYours ? 'GOT_IT' : 'BUNDLE_TAKEN' })) : []}
            running={running}
            tone={(t) => (t.outcome === 'GOT_IT' ? 'told' : 'saw')}
          />
          <figcaption>
            <b>Without a transaction</b>
            {naive ? ` ${n(naive.toldYours)} of ${n(naive.taps)} phones told the bundle was theirs` : ' Read it, see it free, write'}
          </figcaption>
          <p className="lb-fine">
            The same {n(size)} taps, run the way a simple app does it (read, then write with no condition) on a throwaway copy
            of the bundle. This is what a group chat does with people instead of code.
          </p>
        </figure>
      </div>
    </section>
  );
}

function Grid({ size, taps, running, tone }: { size: number; taps: LabTap[]; running: boolean; tone: (t: LabTap) => string }) {
  const cells = taps.length ? taps : Array.from({ length: size }, () => undefined);
  const cols = cells.length > 500 ? 40 : 25;
  // The answers light up in the order they came back, spread over about a second whatever the size.
  const step = 1000 / cells.length;
  return (
    <ol className={`lb-grid ${running ? 'running' : ''}`} style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }} aria-label={`${n(cells.length)} volunteers`}>
      {cells.map((t, i) => (
        <li
          key={i}
          className={t ? tone(t) : 'wait'}
          style={{ animationDelay: t ? `${Math.round(t.order * step)}ms` : `${(i % cols) * 40}ms` }}
          title={t ? `${t.volunteer}: ${t.message}${t.check ? ` (${t.check})` : ''}, ${t.ms} ms` : undefined}
        />
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------- the three conditions

function Checks({ r }: { r?: LabReport }) {
  const all = r ? [...r.race.taps, ...r.fill.taps, ...(r.fill.busy ? [r.fill.busy] : [])] : [];
  const stopped = (check: string) => all.filter((t) => t.check === check && t.stage === 'transaction').length;
  const rows = [
    { check: '#state = :available', says: 'the bundle is still free', count: stopped('#state = :available') },
    { check: 'remaining >= :q', says: 'the shelter still needs this many', count: stopped('remaining >= :q') },
    { check: 'attribute_not_exists(activeBundleId)', says: 'the volunteer is not already carrying a run', count: stopped('attribute_not_exists(activeBundleId)') },
  ];
  const won = r?.fill.taps.filter((t) => t.outcome === 'GOT_IT') ?? [];
  return (
    <section className="lb-step" aria-labelledby="lb-checks">
      <div className="lb-step-text">
        <h2 id="lb-checks">A shelter that's almost covered</h2>
        {r ? (
          <p>
            {r.fill.shelter} needed {r.fill.neededBefore} more blankets, so two more bundles of {r.bundleQty}. {r.fill.taps.length} volunteers tapped{' '}
            {r.fill.taps.length} different bundles for it at once. {won.map((t) => t.volunteer).join(' and ')} got them; the other {r.fill.refused} were told the
            shelter no longer needs a bundle that size.
            {r.fill.busy ? ` At the same moment ${r.fill.busy.volunteer} tried to take a second run and was told to finish the first one.` : ''}
          </p>
        ) : (
          <p>A claim only goes through if all three of these hold at the moment it is written. If any one fails, nothing is written.</p>
        )}
      </div>
      <div className="lb-tx">
        <p className="lb-tx-head">One claim is one <code>TransactWriteItems</code> call, with these conditions:</p>
        <ul>
          {rows.map((row) => (
            <li key={row.check}>
              <code>{row.check}</code>
              <span>{row.says}</span>
              <b>{r ? `stopped ${n(row.count)}` : ''}</b>
            </li>
          ))}
        </ul>
        {r && (
          <p className="lb-fine">
            Counted over this run's {n(all.length)} taps. “Stopped” means the tap had read things as fine and DynamoDB refused the write itself.
          </p>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- 2. the need drops mid-ride

const P = { desk: [70, 236], kg: [110, 50], jm: [300, 200] } as const;

function Reroute({ r }: { r?: LabReport }) {
  const rr = r?.reroute;
  const moved = new Set(rr?.suggestions.map((s) => s.volunteer));
  const riders = rr?.riders ?? ['', '', ''];
  return (
    <section className="lb-step" aria-labelledby="lb-reroute">
      <div className="lb-step-text">
        <h2 id="lb-reroute">The need drops mid-ride</h2>
        {rr ? (
          <p>
            {rr.riders.join(', ').replace(/, ([^,]*)$/, ' and $1')} were riding to {rr.shelter} when its caretaker lowered the ask from {rr.neededBefore} to{' '}
            {rr.neededNow} blankets.{' '}
            {rr.heardAfterMs !== undefined
              ? `${(rr.heardAfterMs / 1000).toFixed(1)} s later, ${rr.via === 'stream' ? 'the DynamoDB Streams handler had' : 'the ledger had'} offered ${rr.suggestions
                  .map((s) => s.volunteer)
                  .join(' and ')} ${rr.to} instead. They accepted. `
              : 'No re-route came back. '}
            {rr.delivered ? `${rr.delivered.volunteer} kept going and handed over at ${rr.delivered.shelter} with the caretaker's code.` : ''}
          </p>
        ) : (
          <p>
            Shelters fill up while volunteers are on the road. Razai notices from the table's change stream and offers the riders the
            next place that needs what they carry. They decide; nothing is moved silently.
          </p>
        )}
        {rr && rr.suggestions[0] && <p className="lb-quote">“{rr.suggestions[0].reason}”</p>}
      </div>
      <figure className="lb-map">
        <svg viewBox="0 0 360 280" role="img" aria-label={rr ? `${rr.suggestions.length} riders re-routed to ${rr.to}, one delivered to ${rr.shelter}` : 'Three riders on the way from the desk to Kashmere Gate'}>
          {riders.map((name, i) => {
            const off = (i - 1) * 14;
            const reroute = !!rr && moved.has(name);
            const done = rr?.delivered?.volunteer === name;
            const turn: [number, number] = [P.desk[0] + (P.kg[0] - P.desk[0]) * 0.45 + off, P.desk[1] + (P.kg[1] - P.desk[1]) * 0.45];
            return (
              <g key={i}>
                {reroute ? (
                  <>
                    <path d={`M${P.desk[0] + off},${P.desk[1]} L${turn[0]},${turn[1]}`} className="gone" />
                    <path d={`M${turn[0]},${turn[1]} Q${turn[0] + 110},${turn[1] - 30 + off} ${P.jm[0] - 16},${P.jm[1] + off * 0.6}`} className="thread new" />
                    <circle cx={turn[0]} cy={turn[1]} r="5" className="rider" />
                  </>
                ) : (
                  <path d={`M${P.desk[0] + off},${P.desk[1]} L${P.kg[0] + off},${P.kg[1] + 18}`} className={done ? 'thread solid' : 'thread'} />
                )}
              </g>
            );
          })}
          <g className="place desk"><rect x={P.desk[0] - 9} y={P.desk[1] - 9} width="18" height="18" rx="4" /><text x={P.desk[0] + 30} y={P.desk[1] + 5}>Desk</text></g>
          <g className="place shelter"><circle cx={P.kg[0]} cy={P.kg[1]} r="14" /><text x={P.kg[0] + 24} y={P.kg[1] + 5}>Kashmere Gate</text></g>
          <g className="place shelter"><circle cx={P.jm[0]} cy={P.jm[1]} r="14" /><text x={P.jm[0]} y={P.jm[1] + 36} textAnchor="middle">Jama Masjid</text></g>
          {rr && (
            <text x={P.kg[0] + 24} y={P.kg[1] - 16} className="drop">
              asks {rr.neededBefore} → {rr.neededNow}
            </text>
          )}
        </svg>
        {rr && (
          <ul className="lb-riders">
            {rr.riders.map((name) => (
              <li key={name} className={moved.has(name) ? 'moved' : 'done'}>
                <b>{name}</b>
                {moved.has(name) ? `accepted ${rr.to}` : rr.delivered?.volunteer === name ? `handed over at ${rr.shelter}` : `still riding to ${rr.shelter}`}
              </li>
            ))}
          </ul>
        )}
        <figcaption className="lb-fine">Sketch, not to scale. Dashed: on the way. Solid: handed over with the code.</figcaption>
      </figure>
    </section>
  );
}

// ---------------------------------------------------------------- the books

function Books({ r }: { r?: LabReport }) {
  return (
    <section className="lb-step" aria-labelledby="lb-books">
      <div className="lb-step-text">
        <h2 id="lb-books">The books, after each step</h2>
        {r ? (
          <p>
            {r.booksAfterClaims.ok && r.booksAfterReroute.ok ? 'Both times, every blanket logged at the desk is in exactly one place. ' : 'The books did not balance: '}
            {r.booksAfterReroute.doubleBooked === 0 ? 'No bundle has two carriers. ' : `${r.booksAfterReroute.doubleBooked} bundles have two carriers. `}
            {r.booksAfterClaims.overPromised + r.booksAfterReroute.overPromised === 0 ? 'No shelter was promised more than it asked for. ' : 'A shelter was promised more than it asked for. '}
            {r.seals.changed === 0
              ? `All ${r.seals.steps} custody steps are sealed, each to the one before, and none was changed.`
              : `${r.seals.changed} bundles have a changed history.`}
          </p>
        ) : (
          <p>Two separate records have to agree on every change: what the desk logged, and where each bundle is now.</p>
        )}
      </div>
      <div className="lb-books">
        <Equation label="After the claims" b={r?.booksAfterClaims} />
        <Equation label="After the re-route and one delivery" b={r?.booksAfterReroute} />
      </div>
    </section>
  );
}

function Equation({ label, b }: { label: string; b?: LabBooks }) {
  const parts: [string, keyof LabBooks][] = [
    ['at the desk', 'available'],
    ['claimed', 'reserved'],
    ['on the way', 'inTransit'],
    ['handed over', 'handedOver'],
    ['delivered', 'verified'],
  ];
  return (
    <div className={`lb-eq ${b ? (b.ok ? 'ok' : 'bad') : ''}`}>
      <p className="lb-eq-label">{label}</p>
      <div className="lb-eq-row">
        <span className="term big"><b>{b ? b.donated : '–'}</b>logged</span>
        <span className="op">=</span>
        {parts.map(([name, key], i) => (
          <span key={key} className="term-wrap">
            {i > 0 && <span className="op">+</span>}
            <span className="term"><b>{b ? String(b[key]) : '–'}</b>{name}</span>
          </span>
        ))}
        {b && <span className={`verdict ${b.ok ? 'ok' : 'bad'}`}>{b.ok ? 'Balanced' : 'Off'}</span>}
      </div>
      {b && (
        <ul className="lb-needs">
          {b.needs.map((n) => (
            <li key={n.shelter}>
              {n.shelter}: asked {n.requested}, on the way {n.pledged}, received {n.received}, still needs {Math.max(0, n.remaining)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
