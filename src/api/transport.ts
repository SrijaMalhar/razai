/**
 * How the web app reaches the backend. Two implementations, chosen at startup:
 *  - AppSync (Amplify Gen 2) when amplify_outputs.json is present: the real AWS backend.
 *  - Local HTTP + Server-Sent Events against packages/local, for development without AWS.
 * The UI shows which one is in use, so a local run is never mistaken for AWS.
 */
export interface ApiError {
  code: string;
  message: string;
  detail?: { holderId?: string };
}

export class RazaiApiError extends Error {
  constructor(public readonly error: ApiError) {
    super(error.message);
  }
}

export interface Transport {
  mode: 'aws' | 'local';
  call<T>(op: string, input?: Record<string, unknown>): Promise<T>;
  /** Fires whenever anything in the drive changes. Returns an unsubscribe function. */
  onChange(cb: (change: { kind: string; bundleId?: string; shelterId?: string }) => void): () => void;
}

export class LocalTransport implements Transport {
  mode = 'local' as const;
  constructor(private readonly userId: () => string | undefined) {}

  async call<T>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(`/api/${op}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-razai-user': this.userId() ?? '' },
      body: JSON.stringify(input),
    }).catch(() => {
      throw new RazaiApiError({ code: 'OFFLINE', message: 'Can’t reach the server. Check your connection.' });
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; error?: ApiError };
    if (!body.ok) throw new RazaiApiError(body.error ?? { code: 'INTERNAL', message: 'Unexpected response' });
    return body.result as T;
  }

  onChange(cb: (c: { kind: string }) => void) {
    const es = new EventSource('/events');
    es.onmessage = (m) => {
      try {
        cb(JSON.parse(m.data));
      } catch {
        /* ignore malformed */
      }
    };
    return () => es.close();
  }
}
