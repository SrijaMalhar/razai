import { useCallback, useEffect, useRef, useState } from 'react';
import { RazaiApiError, type ApiError } from './transport';
import { useSession } from './session';
import { lastSeenKey, loadLast, saveLast } from './lastSeen';

/** With no answer by then, a phone on a weak signal shows what it saw last instead of a spinner. */
const SLOW_MS = 4000;

/**
 * Load an operation and reload it whenever the drive changes, so every screen stays live.
 * With `keep`, each answer is also kept on the phone, and shown (marked with its time) when the server can't be reached.
 */
export function useLive<T>(op: string, input: Record<string, unknown> = {}, opts: { keep?: boolean } = {}) {
  const { transport, me } = useSession();
  const [data, setData] = useState<T>();
  const [error, setError] = useState<ApiError>();
  const [loading, setLoading] = useState(true);
  /** When the data on screen was loaded. */
  const [asOf, setAsOf] = useState<string>();
  /** True while the data on screen came from the phone, not the server. */
  const [fromPhone, setFromPhone] = useState(false);
  const inputKey = JSON.stringify(input);
  const inFlight = useRef(0);
  const shown = useRef(false);
  // Kept per person and per screen, not per input: a volunteer's location changes, their runs don't.
  const keepKey = opts.keep && me ? lastSeenKey(transport.mode, me.userId, op) : undefined;

  const fallBack = useCallback(() => {
    if (!keepKey || shown.current) return;
    const saved = loadLast<T>(keepKey);
    if (!saved) return;
    shown.current = true;
    setData(saved.value);
    setAsOf(saved.savedAt);
    setFromPhone(true);
  }, [keepKey]);

  const load = useCallback(async () => {
    const ticket = ++inFlight.current;
    try {
      const result = await transport.call<T>(op, JSON.parse(inputKey));
      if (ticket === inFlight.current) {
        const now = new Date();
        shown.current = true;
        setData(result);
        setAsOf(now.toISOString());
        setFromPhone(false);
        setError(undefined);
        if (keepKey) saveLast(keepKey, result, now);
      }
    } catch (e) {
      if (ticket === inFlight.current) {
        const err = e instanceof RazaiApiError ? e.error : { code: 'INTERNAL', message: String(e) };
        setError(err);
        if (err.code === 'OFFLINE') fallBack();
      }
    } finally {
      if (ticket === inFlight.current) setLoading(false);
    }
  }, [transport, op, inputKey, keepKey, fallBack]);

  useEffect(() => {
    const slow = setTimeout(fallBack, SLOW_MS);
    return () => clearTimeout(slow);
  }, [fallBack]);

  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = transport.onChange(() => {
      // Coalesce bursts (a claim writes several items) into one reload.
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 120);
    });
    // Clocks move even when data doesn't: holds count down, needs go stale.
    const tick = setInterval(() => void load(), 30_000);
    return () => {
      off();
      clearInterval(tick);
      clearTimeout(timer);
    };
  }, [load, transport]);

  return { data, error, loading, reload: load, asOf, fromPhone };
}

/** Run a mutation with a stable request id per attempt, tracking busy and error state for the button that fired it. */
export function useAction() {
  const { transport } = useSession();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<ApiError>();
  const run = useCallback(
    async <T,>(
      key: string,
      op: string,
      input: Record<string, unknown>,
      opts?: { handle?: (e: ApiError) => boolean },
    ): Promise<T | undefined> => {
      setBusy(key);
      setError(undefined);
      try {
        return await transport.call<T>(op, input);
      } catch (e) {
        const err = e instanceof RazaiApiError ? e.error : { code: 'INTERNAL', message: String(e) };
        // A screen can take over an error itself, e.g. to save the step for later when offline.
        if (!opts?.handle?.(err)) setError(err);
        return undefined;
      } finally {
        setBusy(undefined);
      }
    },
    [transport],
  );
  return { run, busy, error, clearError: () => setError(undefined) };
}
