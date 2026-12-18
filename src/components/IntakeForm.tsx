import { useRef, useState } from 'react';
import type { Bundle, CollectionPoint, Item } from '@razai/core/types';
import { newRequestId, useSession } from '../api/session';
import { RazaiApiError } from '../api/transport';
import { ITEMS, ITEM_LABEL } from '../lib/format';
import { LabelSheet } from './LabelSheet';
import { DonorSlip } from './DonorSlip';

const MAX_BATCH = 50;

/**
 * Log what came in at a collection desk: one bundle, or a stack of identical ones (20 bags of 10 blankets),
 * then print their labels on one sheet.
 */
export function IntakeForm({ points }: { points: CollectionPoint[] }) {
  const { transport } = useSession();
  const [pointId, setPointId] = useState(points[0]?.id ?? '');
  const [item, setItem] = useState<Item>('BLANKET');
  const [qty, setQty] = useState(10);
  const [count, setCount] = useState(1);
  const [email, setEmail] = useState('');
  const [made, setMade] = useState<Bundle[]>([]);
  const [donation, setDonation] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  // One request id per bundle, kept until the whole batch is through: pressing the button again after a
  // failure re-sends the same ids, so bundles that did get logged come back as they are instead of twice.
  // The donation code is kept the same way, so a retried batch stays one donation for the donor.
  const batch = useRef<{ key: string; ids: string[]; donationCode?: string } | undefined>(undefined);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = Math.max(1, Math.min(MAX_BATCH, Math.floor(count) || 1));
    const input = { pointId: pointId || points[0]?.id, item, qty, donorEmail: email.trim() || undefined };
    const key = JSON.stringify({ ...input, n });
    if (batch.current?.key !== key) batch.current = { key, ids: Array.from({ length: n }, () => newRequestId()) };
    const ids = batch.current.ids;

    setError(undefined);
    setMade([]);
    setDonation(undefined);
    setBusy(n === 1 ? 'Logging…' : `Logging 0 of ${n}…`);
    if (!batch.current.donationCode) {
      try {
        const opened = await transport.call<{ code: string }>('openDonation', { pointId: input.pointId, requestId: newRequestId() });
        batch.current.donationCode = opened.code;
      } catch (err) {
        setBusy(undefined);
        setError(err instanceof RazaiApiError ? err.message : String(err));
        return;
      }
    }
    const donationCode = batch.current.donationCode;
    const results: (Bundle | undefined)[] = [];
    let firstError: string | undefined;
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < ids.length) {
        const i = next++;
        try {
          results[i] = await transport.call<Bundle>('logBundle', { ...input, donationCode, requestId: ids[i] });
        } catch (err) {
          firstError ??= err instanceof RazaiApiError ? err.message : String(err);
        }
        done++;
        if (n > 1) setBusy(`Logging ${done} of ${n}…`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, n) }, worker));

    const ok = results.filter((b): b is Bundle => !!b);
    setMade(ok);
    if (ok.length) setDonation(donationCode);
    setBusy(undefined);
    if (ok.length === n) {
      batch.current = undefined;
      setEmail('');
    } else if (n === 1) {
      setError(firstError);
    } else {
      setError(`Logged ${ok.length} of ${n}. The other ${n - ok.length} didn't go through (${firstError}). Press the button again to try just those.`);
    }
  };

  return (
    <form className="col" onSubmit={submit}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <label className="field grow">
          Collection point
          <select value={pointId} onChange={(e) => setPointId(e.target.value)}>
            {points.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Item
          <select value={item} onChange={(e) => setItem(e.target.value as Item)}>
            {ITEMS.map((i) => (
              <option key={i} value={i}>{ITEM_LABEL[i]}</option>
            ))}
          </select>
        </label>
        <label className="field" style={{ width: 90 }}>
          In each
          <input type="number" min={1} max={200} value={qty} onChange={(e) => setQty(Number(e.target.value))} />
        </label>
        <label className="field" style={{ width: 110 }}>
          Bundles like this
          <input type="number" min={1} max={MAX_BATCH} value={count} onChange={(e) => setCount(Number(e.target.value))} />
        </label>
      </div>
      <label className="field">
        Donor email for a delivery receipt (optional)
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Only used to say where the blanket went" />
      </label>
      {email.trim() && count > 1 && <div className="faint">The donor gets one email per bundle, as each one is confirmed at a shelter.</div>}
      <button className="btn" disabled={!!busy || !qty || !count}>
        {busy ?? (count > 1 ? `Log ${Math.min(MAX_BATCH, count)} bundles and make labels` : 'Log bundle and make label')}
      </button>
      {error && <div className="error">{error}</div>}
      {donation && <DonorSlip code={donation} bundles={made} />}
      <LabelSheet bundles={made} points={points} />
    </form>
  );
}
