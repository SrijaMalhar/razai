import { useState } from 'react';
import type { DonationView, EventType } from '@razai/core/types';
import { ITEM_LABEL } from '../lib/format';
import { checkChain, checkProof, tamper, type ChainCheck } from '../lib/verify';

type Bundle = DonationView['bundles'][number];

const STEP: Partial<Record<EventType, string>> = {
  BUNDLE_LOGGED: 'Logged',
  CLAIMED: 'Claimed',
  HOLD_EXPIRED: 'Hold ran out',
  RELEASED: 'Given back',
  PICKED_UP: 'Picked up',
  HANDED_OVER: 'Handed over',
  VERIFIED: 'Confirmed',
  REDIRECT_ACCEPTED: 'Re-routed',
};

interface Result {
  chain: ChainCheck;
  /** Undefined while the walk to the root hasn't run, or there is no root yet. */
  inRoot?: boolean;
}

const matched = (n: number) => (n === 1 ? 'The seal matches' : `All ${n} seals match`);
const short = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The donor's own check: every seal recomputed with this phone's Web Crypto, then each bundle walked up to the
 * drive root. Nothing the server says about the seals is used. "Change one letter" edits a step here on the
 * phone only, to show what a quiet edit in the database would look like.
 */
export function CheckYourself({ view }: { view: DonationView }) {
  const bundles = view.bundles.filter((b) => b.chain?.length);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [running, setRunning] = useState(false);
  const [edited, setEdited] = useState(false);
  if (!bundles.length) return null;
  const root = view.root?.root;
  // The demo edit goes on the bundle that has travelled furthest, one step after it was logged.
  const target = [...bundles].sort((a, b) => b.chain!.length - a.chain!.length)[0]!;
  const editAt = Math.min(1, target.chain!.length - 1);

  const run = async (withEdit: boolean) => {
    setRunning(true);
    setEdited(withEdit);
    setResults({});
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    for (const b of bundles) {
      const chain = withEdit && b.id === target.id ? tamper(b.chain!, editAt) : b.chain!;
      const full = await checkChain(chain);
      // Show the seals filling in one by one, so it reads as work being done here.
      for (let i = 1; i <= full.steps.length; i++) {
        setResults((r) => ({ ...r, [b.id]: { chain: { ...full, steps: full.steps.slice(0, i) } } }));
        if (!reduce) await pause(110);
      }
      const inRoot = root && full.head && b.proof ? await checkProof(b.id, full.head, b.proof, root) : undefined;
      setResults((r) => ({ ...r, [b.id]: { chain: full, inRoot } }));
    }
    setRunning(false);
  };

  const done = bundles.every((b) => results[b.id]?.chain.steps.length === b.chain!.length);
  const allGood = done && bundles.every((b) => results[b.id]!.chain.intact && results[b.id]!.inRoot !== false);
  const steps = bundles.reduce((n, b) => n + b.chain!.length, 0);

  return (
    <section className="cy" aria-labelledby="cy-title">
      <h2 id="cy-title">Check it on this phone</h2>
      <p className="cy-lede">
        Don't take our word for it. Your phone can recompute all {steps} seals from the steps themselves with SHA-256, then follow each bundle
        up to the one root that covers every bundle in the drive.
      </p>
      <div className="cy-actions">
        <button className="lp-btn main" disabled={running} onClick={() => void run(false)}>
          {running && !edited ? 'Checking…' : 'Recompute every seal'}
        </button>
        <button className="lp-btn" disabled={running} onClick={() => void run(true)} title="Edits a copy of one step on this phone only. Nothing is sent.">
          Change one letter
        </button>
      </div>

      {Object.keys(results).length > 0 && (
        <ol className="cy-list">
          {bundles.map((b: Bundle) => {
            const r = results[b.id];
            if (!r) return null;
            return (
              <li key={b.id}>
                <div className="cy-head">
                  <b>{b.qty} {ITEM_LABEL[b.item].toLowerCase()}</b>
                  <span className="faint">{b.id}</span>
                </div>
                <ol className="cy-chain" aria-label={`Seals for ${b.id}`}>
                  {r.chain.steps.map((s, i) => (
                    <li key={i} className={s.ok ? 'ok' : 'bad'} title={`${STEP[s.step.type] ?? s.step.type}\nstored  ${s.step.seal}\nphone   ${s.computed}`}>
                      <i aria-hidden />
                      <span>{STEP[s.step.type] ?? s.step.type}</span>
                      <code>{short(s.computed)}</code>
                    </li>
                  ))}
                </ol>
                {r.chain.steps.length === b.chain!.length && (
                  <p className={`cy-verdict ${r.chain.intact && r.inRoot !== false ? 'ok' : 'bad'}`}>
                    {!r.chain.intact
                      ? `Broken: ${r.chain.problem}. Every seal after it no longer matches.`
                      : r.inRoot === true
                        ? `${matched(r.chain.steps.length)}, and ${b.proof!.length} more ${b.proof!.length === 1 ? 'hash leads' : 'hashes lead'} to the drive root.`
                        : r.inRoot === false
                          ? 'The seals match, but they no longer lead to the drive root.'
                          : `${matched(r.chain.steps.length)}.`}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {done && (
        <p className={`cy-summary ${allGood ? 'ok' : 'bad'}`}>
          {allGood
            ? 'Worked out on this phone: none of these steps has been changed since it happened.'
            : edited
              ? 'That is what a quiet edit looks like. One changed letter breaks its own seal and every seal after it. Press "Recompute every seal" to check the real steps again.'
              : 'Something in this history does not match. The drive coordinator can see which step.'}
        </p>
      )}
      {root && (
        <p className="cy-root">
          Drive root, over {view.root!.bundles} bundles: <code title={root}>{root.slice(0, 16)}…{root.slice(-8)}</code>. The morning report prints the same
          root; when the drive is over, the two match.
        </p>
      )}
    </section>
  );
}
