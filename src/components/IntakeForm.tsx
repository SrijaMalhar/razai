import { useState } from 'react';
import type { Bundle, CollectionPoint, Item } from '@razai/core/types';
import { useAction } from '../api/useLive';
import { newRequestId } from '../api/session';
import { ITEMS, ITEM_LABEL, qtyLabel } from '../lib/format';
import { QrLabel } from './QrLabel';

export function IntakeForm({ points }: { points: CollectionPoint[] }) {
  const [pointId, setPointId] = useState(points[0]?.id ?? '');
  const [item, setItem] = useState<Item>('BLANKET');
  const [qty, setQty] = useState(10);
  const [email, setEmail] = useState('');
  const [made, setMade] = useState<Bundle>();
  const { run, busy, error } = useAction();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const b = await run<Bundle>('log', 'logBundle', { pointId: pointId || points[0]?.id, item, qty, donorEmail: email || undefined, requestId: newRequestId() });
    if (b) {
      setMade(b);
      setEmail('');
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
          How many
          <input type="number" min={1} max={200} value={qty} onChange={(e) => setQty(Number(e.target.value))} />
        </label>
      </div>
      <label className="field">
        Donor email for a delivery receipt (optional)
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Only used to say where the blanket went" />
      </label>
      <button className="btn" disabled={busy === 'log' || !qty}>{busy === 'log' ? 'Logging…' : 'Log bundle and make label'}</button>
      {error && <div className="error">{error.message}</div>}
      {made && <QrLabel id={made.id} text={qtyLabel(made.item, made.qty)} />}
    </form>
  );
}
