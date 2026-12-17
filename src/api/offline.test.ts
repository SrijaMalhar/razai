import { describe, expect, it } from 'vitest';
import { OfflineQueue, memoryStore } from './offline';
import { RazaiApiError } from './transport';

const offline = () => new RazaiApiError({ code: 'OFFLINE', message: 'Can’t reach the server.' });

function harness(reply: (op: string, input: Record<string, unknown>) => unknown) {
  const sent: string[] = [];
  let clock = Date.parse('2026-12-17T16:00:00Z');
  const store = memoryStore();
  const q = new OfflineQueue(
    store,
    async (op, input) => {
      sent.push(`${op}:${input.requestId}`);
      const r = reply(op, input);
      if (r instanceof Error) throw r;
      return r;
    },
    () => new Date(clock),
  );
  return { q, sent, store, tick: (ms: number) => (clock += ms) };
}

describe('offline outbox', () => {
  it('keeps steps while offline and sends them in order once back', async () => {
    let up = false;
    const { q, sent } = harness(() => (up ? { ok: true } : offline()));
    q.add('pickup', { bundleId: 'B-1', scannedId: 'B-1', requestId: 'r1' }, 'Picked up B-1');
    q.add('verify', { bundleId: 'B-1', code: '1234', requestId: 'r2' }, 'Delivered B-1');

    expect(await q.flush()).toEqual({ synced: 0, conflicts: 0, stillOffline: true });
    expect(q.pending()).toHaveLength(2);

    up = true;
    expect(await q.flush()).toEqual({ synced: 2, conflicts: 0, stillOffline: false });
    expect(sent).toEqual(['pickup:r1', 'pickup:r1', 'verify:r2']);
    expect(q.list().map((i) => i.status)).toEqual(['synced', 'synced']);
  });

  it('resends with the same request id, so the server can spot a step it already applied', async () => {
    let calls = 0;
    const { q, sent } = harness(() => (++calls === 1 ? offline() : { ok: true }));
    q.add('handOver', { bundleId: 'B-2', requestId: 'same-id' }, 'Handed over B-2');
    await q.flush();
    await q.flush();
    expect(sent).toEqual(['handOver:same-id', 'handOver:same-id']);
  });

  it('marks a step the server refuses as needing attention, and carries on with the rest', async () => {
    const { q } = harness((op) =>
      op === 'verify' ? new RazaiApiError({ code: 'WRONG_CODE', message: 'That code doesn’t match.' }) : { ok: true },
    );
    q.add('verify', { bundleId: 'B-3', code: '0000', requestId: 'a' }, 'Delivered B-3');
    q.add('handOver', { bundleId: 'B-4', requestId: 'b' }, 'Handed over B-4');
    expect(await q.flush()).toEqual({ synced: 1, conflicts: 1, stillOffline: false });
    expect(q.list()[0]).toMatchObject({ status: 'conflict', message: 'That code doesn’t match.' });
  });

  it('never queues a claim', () => {
    const { q } = harness(() => ({ ok: true }));
    expect(() => q.add('claim', { bundleId: 'B-5', requestId: 'c' }, 'Claimed B-5')).toThrow(/can't be queued/);
  });

  it('does not add the same step twice', () => {
    const { q } = harness(() => offline());
    q.add('pickup', { bundleId: 'B-6', requestId: 'r' }, 'Picked up B-6');
    q.add('pickup', { bundleId: 'B-6', requestId: 'r' }, 'Picked up B-6');
    expect(q.list()).toHaveLength(1);
    expect(q.waiting('pickup', 'B-6')?.id).toBe('r');
  });

  it('survives a reload of the page', async () => {
    const { q, store } = harness(() => offline());
    q.add('pickup', { bundleId: 'B-7', requestId: 'p' }, 'Picked up B-7');
    const again = new OfflineQueue(store, async () => ({ ok: true }));
    expect(again.pending().map((i) => i.id)).toEqual(['p']);
    expect((await again.flush()).synced).toBe(1);
  });

  it('runs one sync at a time even if asked twice', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const store = memoryStore();
    let sends = 0;
    const q = new OfflineQueue(store, async () => {
      sends++;
      await gate;
      return { ok: true };
    });
    q.add('pickup', { bundleId: 'B-8', requestId: 'x' }, 'Picked up B-8');
    const a = q.flush();
    const b = q.flush();
    release();
    await Promise.all([a, b]);
    expect(sends).toBe(1);
  });

  it('clears synced steps after ten minutes but keeps refused ones until dismissed', async () => {
    const { q, tick } = harness((op) => (op === 'verify' ? new RazaiApiError({ code: 'WRONG_CODE', message: 'No' }) : { ok: true }));
    q.add('pickup', { bundleId: 'B-9', requestId: 'ok' }, 'Picked up B-9');
    q.add('verify', { bundleId: 'B-9', code: '1', requestId: 'bad' }, 'Delivered B-9');
    await q.flush();
    tick(11 * 60_000);
    await q.flush();
    expect(q.list().map((i) => i.id)).toEqual(['bad']);
    q.dismiss('bad');
    expect(q.list()).toHaveLength(0);
  });
});
