import { useEffect, useMemo, useRef, useState } from 'react';
import { OfflineQueue, localStore, type FlushResult, type QueuedAction } from './offline';
import { useSession } from './session';

const RETRY_EVERY_MS = 15_000;

/** The volunteer's outbox: kept in this browser, flushed when the connection comes back. */
export function useOutbox(onSynced?: (r: FlushResult) => void) {
  const { transport, me } = useSession();
  const queue = useMemo(
    () => new OfflineQueue(localStore(`razai.outbox.${transport.mode}.${me?.userId ?? 'anon'}`), (op, input) => transport.call(op, input)),
    [transport, me?.userId],
  );
  const [items, setItems] = useState<QueuedAction[]>(() => queue.list());
  const [online, setOnline] = useState(() => navigator.onLine);
  const synced = useRef(onSynced);
  synced.current = onSynced;

  useEffect(() => {
    setItems(queue.list());
    const off = queue.subscribe(() => setItems(queue.list()));
    const flush = async () => {
      if (!queue.pending().length) return;
      const r = await queue.flush();
      if (r.synced || r.conflicts) synced.current?.(r);
    };
    const up = () => {
      setOnline(true);
      void flush();
    };
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    void flush();
    const timer = setInterval(() => void flush(), RETRY_EVERY_MS);
    return () => {
      off();
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
      clearInterval(timer);
    };
  }, [queue]);

  return {
    queue,
    items,
    online,
    sync: async () => {
      const r = await queue.flush();
      if (r.synced || r.conflicts) synced.current?.(r);
    },
  };
}
