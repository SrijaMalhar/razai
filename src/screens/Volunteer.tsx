import { useCallback, useRef, useState } from 'react';
import type { Bundle, CollectionPoint, RedirectSuggestion, Shelter } from '@razai/core/types';
import type { RunOption } from '@razai/core/priority';
import { useAction, useLive } from '../api/useLive';
import { newRequestId } from '../api/session';
import { useOutbox } from '../api/useOutbox';
import { QUEUEABLE } from '../api/offline';
import { SyncStatus } from '../components/SyncStatus';
import { Countdown } from '../components/Countdown';
import { Scanner, canScan } from '../components/Scanner';
import { qtyLabel } from '../lib/format';

interface MyRuns {
  active?: Bundle;
  activeShelter?: Shelter;
  activePoint?: CollectionPoint;
  redirects: RedirectSuggestion[];
  options: RunOption[];
  shelters: Shelter[];
  points: CollectionPoint[];
}

/** One request id per user intent, reused if they tap again after a network blip, so retries stay idempotent. */
function useIntentId() {
  const ids = useRef(new Map<string, string>());
  return {
    get: (key: string) => {
      if (!ids.current.has(key)) ids.current.set(key, newRequestId());
      return ids.current.get(key)!;
    },
    done: (key: string) => ids.current.delete(key),
  };
}

export function Volunteer() {
  const [from, setFrom] = useState<{ lat: number; lng: number }>();
  const { data, error, loading, reload } = useLive<MyRuns>('myRuns', from ? { from } : {});
  const { run, busy, error: actionError, clearError } = useAction();
  const intent = useIntentId();
  const [flash, setFlash] = useState<string>();
  const [label, setLabel] = useState('');
  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const outbox = useOutbox((r) => {
    void reload();
    if (r.synced) setFlash(r.synced === 1 ? 'Back online. Your saved step went through.' : `Back online. ${r.synced} saved steps went through.`);
    else if (r.conflicts) setFlash(undefined);
  });
  const offline = !outbox.online || error?.code === 'OFFLINE';

  const act = useCallback(
    async (key: string, op: string, input: Record<string, unknown>, success?: string, saved?: { label: string; flash: string }) => {
      clearError();
      const payload = { ...input, requestId: intent.get(key) };
      // Pickup, code and hand-over can wait for signal; the same request id goes with them.
      const keep = () => {
        outbox.queue.add(op, payload, saved!.label);
        intent.done(key);
        setFlash(saved!.flash);
        setLabel('');
        setCode('');
        return 'saved' as const;
      };
      const canKeep = !!saved && QUEUEABLE.has(op);
      if (canKeep && !navigator.onLine) return keep();
      let noSignal = false;
      const res = await run(key, op, payload, { handle: (e) => (noSignal = canKeep && e.code === 'OFFLINE') });
      if (noSignal) return keep();
      if (res !== undefined) {
        intent.done(key);
        if (success) setFlash(success);
        setLabel('');
        setCode('');
      } else {
        // A definite "no" from the server: the next tap is a new attempt.
        intent.done(key);
      }
      await reload();
      return res;
    },
    [run, intent, reload, clearError, outbox.queue],
  );

  if (loading && !data) return <div className="empty">Finding the best run for you…</div>;
  if (error && !data) return <div className="phone"><div className="error">{error.message}</div></div>;
  if (!data) return null;
  const shelterName = (id?: string) => data.shelters.find((s) => s.id === id)?.name ?? id;
  const pointName = (id?: string) => data.points.find((p) => p.id === id)?.name ?? id;
  const a = data.active;
  const waiting = (op: string) => !!a && outbox.items.some((i) => i.status === 'pending' && i.op === op && i.input.bundleId === a.id);
  const pickedUpHere = !!a && a.state === 'RESERVED' && waiting('pickup');
  const deliveredHere = waiting('verify') || waiting('handOver');

  return (
    <div className="phone stack-lg">
      {flash && (
        <div className="notice spread" role="status">
          <span>{flash}</span>
          <button className="btn ghost small" onClick={() => setFlash(undefined)}>OK</button>
        </div>
      )}
      {actionError && <div className="error" role="alert">{actionError.message}</div>}
      {offline && (
        <div className="notice offline" role="status">
          You're offline. This is what the phone last knew. Pickups and deliveries are saved here and sync on their own.
        </div>
      )}
      <SyncStatus items={outbox.items} online={!offline} onDismiss={(id) => outbox.queue.dismiss(id)} onRetry={() => void outbox.sync()} />

      {data.redirects.map((r) => (
        <div key={r.bundleId} className="redirect">
          <div style={{ fontWeight: 800, fontSize: 18 }}>Drop at {shelterName(r.toShelterId)} instead</div>
          <p className="muted" style={{ margin: '6px 0 12px' }}>
            {r.reason} {r.extraKm > 0 ? `About ${r.extraKm} km extra.` : r.extraKm < 0 ? `About ${-r.extraKm} km shorter.` : ''}
          </p>
          <div className="row">
            <button className="btn warm grow" disabled={!!busy} onClick={() => act(`redirect-${r.bundleId}`, 'acceptRedirect', { bundleId: r.bundleId }, `Re-routed to ${shelterName(r.toShelterId)}. New code goes to their caretaker.`)}>
              Go there instead
            </button>
            <button className="btn ghost" disabled={!!busy} onClick={() => act(`decline-${r.bundleId}`, 'declineRedirect', { bundleId: r.bundleId })}>
              Keep my route
            </button>
          </div>
        </div>
      ))}

      {a && a.state === 'RESERVED' && !pickedUpHere && (
        <div className="run">
          <div className="head">
            <div className="label">Your run · pick up within</div>
            <Countdown until={a.holdExpiresAt!} className="countdown" />
          </div>
          <div className="body col" style={{ gap: 14 }}>
            <div className="leg">
              <span className="dot from" />
              <div><b>Pick up {a.id}</b><div className="muted">{qtyLabel(a.item, a.qty)} at {pointName(a.pointId)}</div></div>
              <span className="line" />
              <span />
              <span className="dot to" />
              <div><b>{shelterName(a.shelterId)}</b><div className="muted">Deliver here</div></div>
            </div>
            {scanning ? (
              <Scanner
                onClose={() => setScanning(false)}
                onResult={(text) => {
                  setScanning(false);
                  void act('pickup', 'pickup', { bundleId: a.id, scannedId: text }, 'Picked up. Ride safe.', { label: `Picked up ${a.id}`, flash: 'No signal. Pickup saved on this phone and it will sync on its own. Ride safe.' });
                }}
              />
            ) : (
              <>
                {canScan() && <button className="btn big" onClick={() => setScanning(true)}>Scan the bundle's QR label</button>}
                <form className="row" onSubmit={(e) => { e.preventDefault(); void act('pickup', 'pickup', { bundleId: a.id, scannedId: label }, 'Picked up. Ride safe.', { label: `Picked up ${a.id}`, flash: 'No signal. Pickup saved on this phone and it will sync on its own. Ride safe.' }); }}>
                  <input className="grow" style={{ minHeight: 44, minWidth: 0, borderRadius: 10, border: '1px solid var(--line)', padding: '0 10px' }} placeholder="Or type the label on the bundle" value={label} onChange={(e) => setLabel(e.target.value)} />
                  <button className="btn" style={{ whiteSpace: 'nowrap', flexShrink: 0 }} disabled={!label || busy === 'pickup'}>Picked up</button>
                </form>
              </>
            )}
            <button className="btn ghost" disabled={!!busy} onClick={() => act('release', 'release', { bundleId: a.id }, 'Released. Someone else can take it.')}>Can't go, release it</button>
          </div>
        </div>
      )}

      {a && (a.state === 'IN_TRANSIT' || pickedUpHere) && !deliveredHere && (
        <div className="run">
          <div className="head">
            <div className="label">On the way to {pickedUpHere && <span className="pill medium">Pickup not synced yet</span>}</div>
            <div style={{ fontSize: 22, fontWeight: 800 }}>{shelterName(a.shelterId)}</div>
            <div style={{ color: '#d6dfeb' }}>{qtyLabel(a.item, a.qty)} · bundle {a.id}</div>
          </div>
          <form className="body col" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); void act('verify', 'verify', { bundleId: a.id, code }, `Delivered and verified: ${qtyLabel(a.item, a.qty)} at ${shelterName(a.shelterId)}. Thank you.`, { label: `Delivered ${a.id} to ${shelterName(a.shelterId)}`, flash: 'No signal. The code is saved on this phone and gets checked when it syncs.' }); }}>
            <label className="muted" htmlFor="code">Ask the caretaker for the 4-digit code on their screen</label>
            <input id="code" className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="····" />
            <button className="btn big warm" disabled={code.length !== 4 || busy === 'verify'}>{busy === 'verify' ? 'Checking…' : 'Confirm delivery'}</button>
            <button type="button" className="btn ghost" disabled={!!busy} onClick={() => act('handover', 'handOver', { bundleId: a.id }, "Handed over. It counts once the caretaker confirms.", { label: `Handed over ${a.id} at ${shelterName(a.shelterId)}`, flash: 'No signal. Hand-over saved on this phone and it will sync on its own.' })}>
              Caretaker busy? Hand over, they confirm later
            </button>
          </form>
        </div>
      )}

      {a && deliveredHere && (
        <div className="card col" style={{ gap: 6 }}>
          <b>Delivery saved on this phone</b>
          <span className="muted">
            {qtyLabel(a.item, a.qty)} at {shelterName(a.shelterId)}. It counts once it syncs and the server accepts it.
          </span>
        </div>
      )}

      {!a && (
        <>
          <div className="spread">
            <h1>Best run for you now</h1>
            {!from && 'geolocation' in navigator && (
              <button className="btn ghost small" onClick={() => navigator.geolocation.getCurrentPosition((p) => setFrom({ lat: p.coords.latitude, lng: p.coords.longitude }))}>
                Use my location
              </button>
            )}
          </div>
          {offline && data.options.length > 0 && (
            <p className="muted" style={{ margin: 0 }}>Claiming needs a connection, so two people can never be promised the same bundle.</p>
          )}
          {!data.options.length && <div className="card empty">No runs right now. Every shelter's need is covered or no matching bundles are left.</div>}
          {data.options.map((o, i) => (
            <div key={`${o.bundleId}${o.shelterId}`} className="run">
              <div className="head spread">
                <div>
                  <div className="label">{i === 0 ? 'Most needed' : 'Also needed'}</div>
                  <div style={{ fontSize: 20, fontWeight: 800 }}>{qtyLabel(o.item, o.qty)}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 26, fontWeight: 800 }}>{o.priority.score}</div>
                  <div className="label">priority</div>
                </div>
              </div>
              <div className="body col" style={{ gap: 12 }}>
                <div className="leg">
                  <span className="dot from" />
                  <div><b>{pointName(o.pointId)}</b><div className="muted">Pick up {o.bundleId}</div></div>
                  <span className="line" />
                  <span />
                  <span className="dot to" />
                  <div><b>{shelterName(o.shelterId)}</b><div className="muted">{o.km} km in all</div></div>
                </div>
                <ul className="reasons">{o.priority.reasons.slice(0, 3).map((r) => <li key={r}>{r}</li>)}</ul>
                <button
                  className={`btn big ${i === 0 ? 'warm' : ''}`}
                  disabled={!!busy || offline}
                  onClick={() => act(`claim-${o.bundleId}`, 'claim', { bundleId: o.bundleId, shelterId: o.shelterId }, `It's yours for 20 minutes. Head to ${pointName(o.pointId)}.`)}
                >
                  {offline ? 'Needs a connection' : busy === `claim-${o.bundleId}` ? 'Claiming…' : 'Claim this run'}
                </button>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
