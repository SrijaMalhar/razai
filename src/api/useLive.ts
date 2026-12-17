import { useCallback, useEffect, useRef, useState } from 'react';
import { RazaiApiError, type ApiError } from './transport';
import { useSession } from './session';

/** Load an operation and reload it whenever the drive changes, so every screen stays live. */
export function useLive<T>(op: string, input: Record<string, unknown> = {}) {
  const { transport } = useSession();
  const [data, setData] = useState<T>();
  const [error, setError] = useState<ApiError>();
  const [loading, setLoading] = useState(true);
  const inputKey = JSON.stringify(input);
  const inFlight = useRef(0);

  const load = useCallback(async () => {
    const ticket = ++inFlight.current;
    try {
      const result = await transport.call<T>(op, JSON.parse(inputKey));
      if (ticket === inFlight.current) {
        setData(result);
        setError(undefined);
      }
    } catch (e) {
      if (ticket === inFlight.current) setError(e instanceof RazaiApiError ? e.error : { code: 'INTERNAL', message: String(e) });
    } finally {
      if (ticket === inFlight.current) setLoading(false);
    }
  }, [transport, op, inputKey]);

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

  return { data, error, loading, reload: load };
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
