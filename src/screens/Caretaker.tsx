import { useEffect, useState } from 'react';
import type { Incoming, Item, Need, Shelter } from '@razai/core/types';
import { useAction, useLive } from '../api/useLive';
import { TelegramLink } from '../components/TelegramLink';
import { newRequestId } from '../api/session';
import { ITEMS, ITEM_LABEL, ago, qtyLabel } from '../lib/format';

interface IncomingView {
  shelter?: Shelter;
  needs: Need[];
  incoming: Incoming[];
}

const RECONFIRM_HOURS = 3;

function NeedRow({ item, need, onSave, onConfirm, busy }: {
  item: Item;
  need?: Need;
  onSave: (requested: number) => void;
  onConfirm: () => void;
  busy: boolean;
}) {
  const [value, setValue] = useState(need?.requested ?? 0);
  useEffect(() => setValue(need?.requested ?? 0), [need?.requested]);
  const stale = need && need.requested > 0 && (Date.now() - Date.parse(need.confirmedAt)) / 3_600_000 > RECONFIRM_HOURS;
  const changed = value !== (need?.requested ?? 0);
  return (
    <div className={`need ${stale ? 'stale' : ''}`}>
      <div className="spread">
        <div>
          <div className="need-title" style={{ fontWeight: 700 }}>{ITEM_LABEL[item]}</div>
          <div className="faint">
            {need ? `${need.received} received · ${need.pledged} on the way · confirmed ${ago(need.confirmedAt)}` : 'Not asked for yet'}
          </div>
        </div>
        <div className="stepper">
          <button type="button" aria-label={`Fewer ${ITEM_LABEL[item]}`} onClick={() => setValue(Math.max(0, value - 5))}>−</button>
          <input aria-label={`${ITEM_LABEL[item]} needed`} inputMode="numeric" value={value} onChange={(e) => setValue(Math.max(0, Number(e.target.value.replace(/\D/g, '')) || 0))} />
          <button type="button" aria-label={`More ${ITEM_LABEL[item]}`} onClick={() => setValue(value + 5)}>+</button>
        </div>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        {changed && <button className="btn small" disabled={busy} onClick={() => onSave(value)}>Save: need {value} in total</button>}
        {!changed && need && need.requested > 0 && (
          <button className={`btn small ${stale ? 'warm' : 'ghost'}`} disabled={busy} onClick={onConfirm}>
            {stale ? `Still need ${Math.max(0, need.remaining)}? Yes` : 'Still accurate'}
          </button>
        )}
      </div>
    </div>
  );
}

export function Caretaker() {
  const { data, error, loading, reload } = useLive<IncomingView>('incoming');
  const { run, busy, error: actionError } = useAction();
  const [flash, setFlash] = useState<string>();

  if (loading && !data) return <div className="empty">Loading your shelter…</div>;
  if (error && !data) return <div className="phone"><div className="error">{error.message}</div></div>;
  if (!data?.shelter) return <div className="phone"><div className="error">Your account isn't linked to a shelter yet. Ask the coordinator.</div></div>;
  const s = data.shelter;

  const save = async (item: Item, requested: number) => {
    const res = await run('save', 'setNeed', { item, requested, requestId: newRequestId() });
    if (res) setFlash(`Saved. Volunteers now see ${requested} ${ITEM_LABEL[item].toLowerCase()} in total for ${s.name}.`);
    await reload();
  };

  return (
    <div className="phone stack-lg">
      <div>
        <h1>{s.name}</h1>
        <div className="faint">{s.occupancy} staying tonight · {s.capacity} places {s.seeded && <span className="pill demo">Demo data</span>}</div>
      </div>
      {flash && <div className="notice" role="status">{flash}</div>}
      {actionError && <div className="error" role="alert">{actionError.message}</div>}

      <div>
        <div className="section-title">Coming to you</div>
        {!data.incoming.length && <div className="card empty">Nothing on the way yet.</div>}
        {data.incoming.map((i) => (
          <div key={i.bundleId} className="card" style={{ marginBottom: 10 }}>
            <div className="spread">
              <div>
                <div style={{ fontWeight: 700 }}>{qtyLabel(i.item, i.qty)}</div>
                <div className="faint">
                  {i.volunteerName} · {i.state === 'RESERVED' ? 'picking up' : i.state === 'IN_TRANSIT' ? 'on the way' : 'handed over, please confirm'}
                </div>
              </div>
              {i.state !== 'HANDED_OVER' && (
                <div style={{ textAlign: 'right' }}>
                  <div className="faint">Read this code out at handover</div>
                  <div className="code-big">{i.code}</div>
                </div>
              )}
            </div>
            {i.state !== 'RESERVED' && (
              <button
                className="btn big"
                style={{ marginTop: 10 }}
                disabled={!!busy}
                onClick={async () => {
                  const res = await run(`confirm-${i.bundleId}`, 'confirmReceived', { bundleId: i.bundleId, requestId: newRequestId() });
                  if (res) setFlash(`Thank you. ${qtyLabel(i.item, i.qty)} recorded as received.`);
                  await reload();
                }}
              >
                We received {qtyLabel(i.item, i.qty)}
              </button>
            )}
          </div>
        ))}
      </div>

      <div>
        <div className="section-title">What you need tonight</div>
        {ITEMS.map((item) => (
          <NeedRow
            key={item}
            item={item}
            need={data.needs.find((n) => n.item === item)}
            busy={!!busy}
            onSave={(v) => void save(item, v)}
            onConfirm={async () => {
              await run('reconfirm', 'reconfirmNeed', { item });
              setFlash('Thanks. Marked as still accurate.');
              await reload();
            }}
          />
        ))}
      </div>

      <TelegramLink />
    </div>
  );
}
