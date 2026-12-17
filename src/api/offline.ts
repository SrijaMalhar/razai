/**
 * A small outbox for volunteers on a weak signal.
 *
 * Only steps that the server can safely apply later are queued: the pickup scan, the delivery code
 * and the hand-over. A claim is never queued, because a reservation means nothing until the server
 * has made it; offline, the claim buttons say so instead.
 *
 * Each queued step keeps the request id it was first tried with. The ledger treats a repeated
 * request id as the same request, so a step that did reach the server before the connection
 * dropped is not applied twice when the queue sends it again.
 */
import { RazaiApiError, type ApiError } from './transport';

export const QUEUEABLE = new Set(['pickup', 'verify', 'handOver']);

export type QueueStatus = 'pending' | 'synced' | 'conflict';

export interface QueuedAction {
  /** The request id, which the server uses to recognise a retry. */
  id: string;
  op: string;
  input: Record<string, unknown>;
  /** What the volunteer did, in their words: "Picked up B-0012". */
  label: string;
  queuedAt: string;
  status: QueueStatus;
  attempts: number;
  /** The server's reason when it refused the step. */
  message?: string;
  syncedAt?: string;
}

export interface QueueStore {
  load(): QueuedAction[];
  save(items: QueuedAction[]): void;
}

export function localStore(key: string): QueueStore {
  return {
    load() {
      try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as QueuedAction[]) : [];
      } catch {
        return [];
      }
    },
    save(items) {
      localStorage.setItem(key, JSON.stringify(items));
    },
  };
}

export function memoryStore(initial: QueuedAction[] = []): QueueStore {
  let items = initial;
  return { load: () => items, save: (next) => (items = next) };
}

/** Errors that mean "try again later" rather than "the server said no". */
function isRetryable(e: ApiError): boolean {
  return e.code === 'OFFLINE' || e.code === 'INTERNAL';
}

const MAX_RETRIES_ON_SERVER_ERROR = 5;
const KEEP_SYNCED_MS = 10 * 60_000;

export interface FlushResult {
  synced: number;
  conflicts: number;
  stillOffline: boolean;
}

export class OfflineQueue {
  private items: QueuedAction[];
  private flushing: Promise<FlushResult> | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: QueueStore,
    private readonly send: (op: string, input: Record<string, unknown>) => Promise<unknown>,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.items = store.load();
  }

  list(): QueuedAction[] {
    return this.items;
  }

  pending(): QueuedAction[] {
    return this.items.filter((i) => i.status === 'pending');
  }

  /** The pending step of this kind for a bundle, if one is waiting. */
  waiting(op: string, bundleId: string): QueuedAction | undefined {
    return this.items.find((i) => i.status === 'pending' && i.op === op && i.input.bundleId === bundleId);
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  add(op: string, input: Record<string, unknown>, label: string): QueuedAction {
    if (!QUEUEABLE.has(op)) throw new Error(`${op} can't be queued offline`);
    const id = input.requestId;
    if (typeof id !== 'string' || !id) throw new Error('A queued step needs its request id');
    const existing = this.items.find((i) => i.id === id);
    if (existing) return existing;
    const item: QueuedAction = { id, op, input, label, queuedAt: this.now().toISOString(), status: 'pending', attempts: 0 };
    this.update([...this.items, item]);
    return item;
  }

  dismiss(id: string) {
    this.update(this.items.filter((i) => i.id !== id || i.status === 'pending'));
  }

  /** Send waiting steps in the order they happened. Stops at the first one that can't reach the server. */
  flush(): Promise<FlushResult> {
    this.flushing ??= this.run().finally(() => (this.flushing = undefined));
    return this.flushing;
  }

  private async run(): Promise<FlushResult> {
    const result: FlushResult = { synced: 0, conflicts: 0, stillOffline: false };
    this.prune();
    for (const item of this.pending()) {
      try {
        await this.send(item.op, item.input);
        this.patch(item.id, { status: 'synced', syncedAt: this.now().toISOString(), attempts: item.attempts + 1 });
        result.synced++;
      } catch (e) {
        const err: ApiError = e instanceof RazaiApiError ? e.error : { code: 'OFFLINE', message: String(e) };
        const attempts = item.attempts + 1;
        if (isRetryable(err) && !(err.code === 'INTERNAL' && attempts >= MAX_RETRIES_ON_SERVER_ERROR)) {
          this.patch(item.id, { attempts });
          result.stillOffline = true;
          break;
        }
        this.patch(item.id, { status: 'conflict', message: err.message, attempts });
        result.conflicts++;
      }
    }
    return result;
  }

  private prune() {
    const cutoff = this.now().getTime() - KEEP_SYNCED_MS;
    const kept = this.items.filter((i) => i.status !== 'synced' || Date.parse(i.syncedAt ?? i.queuedAt) > cutoff);
    if (kept.length !== this.items.length) this.update(kept);
  }

  private patch(id: string, change: Partial<QueuedAction>) {
    this.update(this.items.map((i) => (i.id === id ? { ...i, ...change } : i)));
  }

  private update(next: QueuedAction[]) {
    this.items = next;
    this.store.save(next);
    for (const cb of this.listeners) cb();
  }
}
