import { useEffect, useState } from 'react';
import type { Item, Need, Shelter } from '@razai/core/types';
import { useAction } from '../api/useLive';
import { newRequestId } from '../api/session';
import { ITEMS, ITEM_LABEL, ago } from '../lib/format';

/**
 * For the shelter that rings the coordinator instead of using the app.
 * Same setNeed call a caretaker makes; the log records it as phoned in.
 */
function Row({ shelter, item, need, onSaved }: { shelter: Shelter; item: Item; need?: Need; onSaved: (text: string) => void }) {
  const { run, busy, error } = useAction();
  const current = need?.requested ?? 0;
  const [value, setValue] = useState(current);
  useEffect(() => setValue(current), [current]);
  const changed = value !== current;
  const onTheWay = need ? need.pledged : 0;
  const below = changed && value < onTheWay + (need?.received ?? 0);

  const save = async () => {
    const res = await run('save', 'setNeed', { shelterId: shelter.id, item, requested: value, requestId: newRequestId() });
    if (res) onSaved(`${shelter.name}: ${ITEM_LABEL[item].toLowerCase()} now ${value} in total, logged as phoned in.`);
  };

  return (
    <div className="need">
      <div className="spread">
        <div>
          <div style={{ fontWeight: 700 }}>{ITEM_LABEL[item]}</div>
          <div className="faint">
            {need
              ? `${need.received} received · ${need.pledged} on the way · confirmed ${ago(need.confirmedAt)}`
              : 'Not asked for yet'}
          </div>
        </div>
        <div className="stepper">
          <button type="button" aria-label={`Fewer ${ITEM_LABEL[item]}`} onClick={() => setValue(Math.max(0, value - 5))}>−</button>
          <input aria-label={`${ITEM_LABEL[item]} needed`} inputMode="numeric" value={value} onChange={(e) => setValue(Math.max(0, Number(e.target.value.replace(/\D/g, '')) || 0))} />
          <button type="button" aria-label={`More ${ITEM_LABEL[item]}`} onClick={() => setValue(value + 5)}>+</button>
        </div>
      </div>
      {below && (
        <div className="notice" style={{ marginTop: 8 }}>
          {onTheWay} already on the way. Volunteers carrying the extra get a suggestion to take it to another shelter. Nobody is moved without saying yes.
        </div>
      )}
      {changed && (
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn small" disabled={!!busy} onClick={save}>Save: need {value} in total</button>
          <button className="btn small ghost" disabled={!!busy} onClick={() => setValue(current)}>Undo</button>
        </div>
      )}
      {error && <div className="error" style={{ marginTop: 8 }}>{error.message}</div>}
    </div>
  );
}

export function ShelterNeeds({ shelters, needs }: { shelters: Shelter[]; needs: Need[] }) {
  const [shelterId, setShelterId] = useState(shelters[0]?.id ?? '');
  const [flash, setFlash] = useState<string>();
  const shelter = shelters.find((s) => s.id === shelterId);
  if (!shelter) return <div className="faint">No shelters in this drive yet.</div>;
  return (
    <div className="col" style={{ gap: 10 }}>
      <p className="faint" style={{ margin: 0 }}>
        For a caretaker who phones instead of using the app. Changes go to volunteers straight away and show in the log as phoned in.
      </p>
      <label className="field">
        Shelter
        <select value={shelterId} onChange={(e) => { setShelterId(e.target.value); setFlash(undefined); }}>
          {shelters.map((s) => (
            <option key={s.id} value={s.id}>{s.name}{s.seeded ? ' (demo)' : ''}</option>
          ))}
        </select>
      </label>
      {flash && <div className="notice" role="status">{flash}</div>}
      {ITEMS.map((item) => (
        <Row
          key={`${shelter.id}-${item}`}
          shelter={shelter}
          item={item}
          need={needs.find((n) => n.shelterId === shelter.id && n.item === item)}
          onSaved={setFlash}
        />
      ))}
    </div>
  );
}
