import { useState } from 'react';
import type { Escalation } from '@razai/core/escalations';
import { useAction } from '../api/useLive';

/**
 * What needs the coordinator now, as cards with the next step on them. A button only appears where the app
 * can really do the step: reconfirming a need the caretaker confirmed by phone, or giving a held run back.
 * Everything else points to the place on the map, because a person has to make the call.
 */
export function Escalations(props: { items: Escalation[]; onFocus?: (shelterId: string) => void; onDone?: () => void }) {
  const { run, busy, error } = useAction();
  const [done, setDone] = useState<Record<string, string>>({});
  if (!props.items.length) return <div className="calm">Nothing needs you right now. Every run is on time and every need is fresh.</div>;
  const act = async (key: string, op: string, input: Record<string, unknown>, said: string) => {
    const ok = await run(key, op, input);
    if (ok !== undefined) {
      setDone((d) => ({ ...d, [key]: said }));
      props.onDone?.();
    }
  };
  return (
    <div className="asks">
      {error && <div className="error">{error.message}</div>}
      {props.items.slice(0, 8).map((e, i) => {
        const key = `${e.kind}${e.bundleId ?? ''}${e.shelterId ?? ''}${e.item ?? ''}${i}`;
        return (
          <div key={key} className={`ask ${e.severity}`}>
            <b>{e.title}</b>
            <p>{e.why}</p>
            <p className="ask-next">{e.action}</p>
            {done[key] ? (
              <div className="ask-done">{done[key]}</div>
            ) : (
              <div className="row" style={{ flexWrap: 'wrap', marginTop: 10 }}>
                {e.kind === 'NEEDS_RECONFIRMATION' && e.shelterId && e.item && (
                  <button
                    className="btn small"
                    disabled={!!busy}
                    onClick={() => act(key, 'reconfirmNeed', { shelterId: e.shelterId, item: e.item }, 'Marked as still needed, confirmed by phone.')}
                  >
                    {busy === key ? 'Saving…' : 'Caretaker confirmed by phone'}
                  </button>
                )}
                {e.kind === 'HOLD_EXPIRING' && e.bundleId && (
                  <button
                    className="btn small"
                    disabled={!!busy}
                    onClick={() => act(key, 'release', { bundleId: e.bundleId }, 'Given back. The bundle is free for the next volunteer.')}
                  >
                    {busy === key ? 'Giving back…' : 'Give this run back'}
                  </button>
                )}
                {e.shelterId && props.onFocus && (
                  <button className="btn small ghost" onClick={() => props.onFocus!(e.shelterId!)}>
                    Show on the map
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
