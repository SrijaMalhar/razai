import { useCallback, useEffect, useState } from 'react';
import type { DonationStage, DonationView } from '@razai/core/types';
import { clock, qtyLabel, ITEM_LABEL } from '../lib/format';
import { CheckYourself } from '../components/CheckYourself';
import './landing.css';
import './track.css';

type Bundle = DonationView['bundles'][number];

const ORDER: DonationStage[] = ['DELIVERED', 'HANDED_OVER', 'ON_THE_WAY', 'CLAIMED', 'AT_DESK'];

function line(b: Bundle, point: string): string {
  switch (b.stage) {
    case 'DELIVERED':
      return `Confirmed by ${b.shelter ?? 'the shelter'}${b.deliveredAt ? ` at ${clock(b.deliveredAt)}` : ''}`;
    case 'HANDED_OVER':
      return `Handed over at ${b.shelter ?? 'the shelter'}, waiting for the shelter to confirm`;
    case 'ON_THE_WAY':
      return `On the way to ${b.shelter ?? 'a shelter'}${b.pickedUpAt ? `, picked up at ${clock(b.pickedUpAt)}` : ''}`;
    case 'CLAIMED':
      return `A volunteer is about to take it to ${b.shelter ?? 'a shelter'}`;
    default:
      return `Waiting at ${point}`;
  }
}

/** "20 blankets" when the bundles hold the same thing, "25 items" when they don't. */
function together(bs: Bundle[]): string {
  const n = bs.reduce((t, b) => t + b.qty, 0);
  return new Set(bs.map((b) => b.item)).size === 1 ? qtyLabel(bs[0]!.item, n) : `${n} items`;
}

/** One sentence that answers the donor's question before they read anything else. */
function headline(v: DonationView): string {
  const total = v.bundles.reduce((n, b) => n + b.qty, 0);
  const done = v.bundles.filter((b) => b.stage === 'DELIVERED').reduce((n, b) => n + b.qty, 0);
  const items = new Set(v.bundles.map((b) => b.item));
  const noun = items.size === 1 ? ITEM_LABEL[v.bundles[0]!.item].toLowerCase() : 'items';
  if (!v.bundles.length) return 'Nothing has been logged under this code yet.';
  if (done === total) return `All ${total} ${noun} have reached a shelter.`;
  if (done === 0) return `None of the ${total} ${noun} has reached a shelter yet.`;
  return `${done} of the ${total} ${noun} have reached a shelter.`;
}

/**
 * The donor's page, no sign-in: type the code from the desk's slip and see each bundle as a patch of a quilt
 * that fills in once a shelter confirms it. Names the shelters, never the people who carried or received it.
 */
export function Track({ code: initial, lookupUrl, onOpenApp }: { code?: string; lookupUrl: string; onOpenApp: () => void }) {
  const [typed, setTyped] = useState(initial ?? '');
  const [view, setView] = useState<DonationView>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [checkedAt, setCheckedAt] = useState<number>();

  const load = useCallback(
    async (code: string, quiet = false) => {
      if (!quiet) setBusy(true);
      try {
        const res = await fetch(`${lookupUrl}?code=${encodeURIComponent(code)}`);
        const body = (await res.json()) as { ok: boolean; result?: DonationView; error?: { message: string } };
        if (body.ok && body.result) {
          setView(body.result);
          setTyped(body.result.code);
          setError(undefined);
          setCheckedAt(Date.now());
        } else if (!quiet) {
          setView(undefined);
          setError(body.error?.message ?? 'Could not look that up.');
        }
      } catch {
        if (!quiet) setError('Could not reach Razai. Check your connection and try again.');
      } finally {
        if (!quiet) setBusy(false);
      }
    },
    [lookupUrl],
  );

  useEffect(() => {
    if (initial) {
      setTyped(initial);
      void load(initial);
    }
  }, [initial, load]);

  // A drive night moves; check again every minute while the page is open.
  useEffect(() => {
    if (!view) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void load(view.code, true);
    }, 60_000);
    return () => clearInterval(t);
  }, [view, load]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const code = typed.trim();
    if (!code) return;
    // Put the code in the address, so the page can be bookmarked or sent on.
    if (window.location.hash !== `#/track/${code}`) window.location.hash = `#/track/${code}`;
    else void load(code);
  };

  const sorted = view ? [...view.bundles].sort((a, b) => ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage)) : [];
  const shelters = new Map<string, Bundle[]>();
  for (const b of sorted) if (b.stage === 'DELIVERED') shelters.set(b.shelter ?? 'A shelter', [...(shelters.get(b.shelter ?? 'A shelter') ?? []), b]);
  const moving = sorted.filter((b) => b.stage !== 'DELIVERED');

  return (
    <div className="lp track">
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

      <main className="tr-main">
        <section className="tr-ask">
          <h1>Where did your donation go?</h1>
          <p className="lede">Type the code from the slip the collection desk gave you. Each bundle shows up as a patch, and it fills in when a shelter confirms it arrived.</p>
          <form className="tr-form" onSubmit={submit}>
            <label htmlFor="tr-code">Donation code</label>
            <div className="tr-row">
              <input
                id="tr-code"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder="D-7KQ2-M9XA"
                autoCapitalize="characters"
                autoComplete="off"
                spellCheck={false}
                maxLength={20}
              />
              <button className="lp-btn main" disabled={busy || !typed.trim()}>{busy ? 'Looking…' : 'Find it'}</button>
            </div>
          </form>
          {error && <p className="tr-error" role="alert">{error}</p>}
          {!view && !error && (
            <p className="lp-note">
              No code yet? See the demo drive's donation: <a href="#/track/D-DEMO-2026">D-DEMO-2026</a>.
            </p>
          )}
          <p className="lp-note">No sign-in. This page names the shelter each bundle went to, never who carried it or who received it.</p>
        </section>

        <section className="tr-result" aria-live="polite">
          {view ? (
            <>
              <div className="tr-meta">
                <span>Logged at {view.point}, {clock(view.loggedAt)}</span>
                {view.seeded && <span className="pill demo">Demo data</span>}
              </div>
              <p className="tr-head">{headline(view)}</p>

              <ol className="tr-quilt" aria-label="Your bundles, one patch each">
                {sorted.map((b) => (
                  <li
                    key={b.id}
                    className={`patch ${b.stage.toLowerCase()}${b.custody.intact ? '' : ' tampered'}`}
                    title={`${line(b, view.point)}${b.custody.seal ? `\nSeal ${b.custody.seal}, ${b.custody.steps} steps` : ''}`}
                  >
                    {b.custody.intact && !b.custody.unsealed && <i className="knot" aria-hidden />}
                    <b>{b.qty}</b>
                    <span>{ITEM_LABEL[b.item].toLowerCase()}</span>
                  </li>
                ))}
              </ol>
              <ul className="tr-key" aria-hidden>
                <li><i className="patch delivered" />Confirmed by a shelter</li>
                <li><i className="patch on_the_way" />On the way</li>
                <li><i className="patch at_desk" />At the desk</li>
              </ul>

              <Seals bundles={view.bundles} />

              {shelters.size > 0 && (
                <div className="tr-where">
                  {[...shelters].map(([name, bs]) => (
                    <div key={name} className="tr-place">
                      <b>{name}</b>
                      <span>
                        {bs.length === 1 ? qtyLabel(bs[0]!.item, bs[0]!.qty) : `${bs.length} bundles, ${together(bs)}`}, confirmed
                        {bs[0]!.deliveredAt ? ` at ${clock(bs[0]!.deliveredAt)}` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {moving.length > 0 && (
                <ul className="tr-moving">
                  {moving.map((b) => (
                    <li key={b.id}>
                      <span className="tr-what">{qtyLabel(b.item, b.qty)}</span> {line(b, view.point)}
                    </li>
                  ))}
                </ul>
              )}
              <CheckYourself key={view.code} view={view} />
              {checkedAt && <p className="lp-note">Checked at {clock(new Date(checkedAt).toISOString())}. This page checks again every minute.</p>}
            </>
          ) : (
            <div className="tr-empty" aria-hidden>
              {Array.from({ length: 6 }, (_, i) => (
                <i key={i} className="patch at_desk" />
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

/** What the knots on the patches mean, and the one thing a donor needs to know if any history was changed. */
function Seals({ bundles }: { bundles: Bundle[] }) {
  const checked = bundles.filter((b) => !b.custody.unsealed);
  if (!checked.length) return null;
  const broken = checked.filter((b) => !b.custody.intact);
  const steps = checked.reduce((n, b) => n + b.custody.steps, 0);
  return broken.length ? (
    <p className="tr-seal bad">
      The history of {broken.length === 1 ? 'one bundle' : `${broken.length} bundles`} was changed after it happened. The drive's coordinator
      can see which step.
    </p>
  ) : (
    <p className="tr-seal">
      <i className="knot" aria-hidden />
      Every step these bundles took is sealed to the one before it ({steps} steps so far), so none of this can be quietly rewritten later.
    </p>
  );
}
