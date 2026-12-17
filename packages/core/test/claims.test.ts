import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { freshLedger, seed, bundles } from './fixture.js';
import { checkBalance } from '../src/balance.js';
import { RazaiError } from '../src/errors.js';

describe('claims', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 60);
  });
  afterAll(async () => ctx.cleanup());

  it('lets exactly one of 50 simultaneous claims win the same bundle', async () => {
    const { ledger } = ctx;
    await ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 200, actor: 'caretaker' });
    const [b] = await bundles(ledger, 1);
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) =>
        ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: `V${i + 1}`, requestId: randomUUID() }),
      ),
    );
    const wins = results.filter((r) => r.status === 'fulfilled');
    const losses = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(49);
    for (const l of losses) {
      expect(l.reason).toBeInstanceOf(RazaiError);
      expect((l.reason as RazaiError).code).toBe('BUNDLE_TAKEN');
    }
    const snap = await ledger.snapshot();
    const need = snap.needs.find((n) => n.shelterId === 'S-SKK')!;
    expect(need.pledged).toBe(10);
    expect(need.remaining).toBe(190);
    expect(checkBalance(snap)).toMatchObject({ ok: true, violations: [] });
  });

  it('never over-fills a need when many volunteers race for many bundles', async () => {
    const { ledger } = ctx;
    // Nizamuddin wants 50 blankets; 12 bundles of 10 are on offer; 40 volunteers race.
    await ledger.setNeed({ shelterId: 'S-NZM', item: 'BLANKET', requested: 50, actor: 'caretaker' });
    const pool = await bundles(ledger, 12, 'BLANKET', 10, 'P-GURUDWARA').then((bs) => bs.map((b) => b.id));
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, (_, i) =>
        ledger.claim({
          bundleId: pool[i % pool.length]!,
          shelterId: 'S-NZM',
          volunteerId: `V${i + 11}`,
          requestId: randomUUID(),
        }),
      ),
    );
    const wins = results.filter((r) => r.status === 'fulfilled').length;
    expect(wins).toBe(5);
    const snap = await ledger.snapshot();
    const need = snap.needs.find((n) => n.shelterId === 'S-NZM')!;
    expect(need.pledged).toBe(50);
    expect(need.remaining).toBe(0);
    expect(checkBalance(snap).violations).toEqual([]);
  });

  it('rejects a bundle bigger than what the shelter still needs', async () => {
    const { ledger } = ctx;
    await ledger.setNeed({ shelterId: 'S-AIIMS', item: 'JACKET_CHILD', requested: 6, actor: 'caretaker' });
    const [b] = await bundles(ledger, 1, 'JACKET_CHILD', 10);
    await expect(ledger.claim({ bundleId: b!.id, shelterId: 'S-AIIMS', volunteerId: 'V55', requestId: randomUUID() })).rejects.toMatchObject({
      code: 'NEED_FILLED',
    });
    const after = await ledger.getBundle(b!.id);
    expect(after?.state).toBe('AVAILABLE');
  });

  it('gives a volunteer one run at a time', async () => {
    const { ledger } = ctx;
    await ledger.setNeed({ shelterId: 'S-AIIMS', item: 'THERMAL', requested: 100, actor: 'caretaker' });
    const [a, b] = await bundles(ledger, 2, 'THERMAL', 5);
    await ledger.claim({ bundleId: a!.id, shelterId: 'S-AIIMS', volunteerId: 'V56', requestId: randomUUID() });
    await expect(ledger.claim({ bundleId: b!.id, shelterId: 'S-AIIMS', volunteerId: 'V56', requestId: randomUUID() })).rejects.toMatchObject({
      code: 'VOLUNTEER_BUSY',
    });
    expect((await ledger.getBundle(b!.id))?.state).toBe('AVAILABLE');
  });

  it('treats a retried tap with the same request id as the same claim', async () => {
    const { ledger } = ctx;
    await ledger.setNeed({ shelterId: 'S-AIIMS', item: 'JACKET_ADULT', requested: 100, actor: 'caretaker' });
    const [b] = await bundles(ledger, 1, 'JACKET_ADULT', 10);
    const requestId = randomUUID();
    // The same request sent five times at once, as a flaky phone might.
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => ledger.claim({ bundleId: b!.id, shelterId: 'S-AIIMS', volunteerId: 'V57', requestId })),
    );
    const ok = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof ledger.claim>>> => r.status === 'fulfilled');
    expect(ok.length).toBe(5);
    expect(new Set(ok.map((r) => r.value.holdExpiresAt)).size).toBe(1);
    const history = await ledger.bundleHistory(b!.id);
    expect(history.filter((e) => e.type === 'CLAIMED')).toHaveLength(1);
    const need = (await ledger.snapshot()).needs.find((n) => n.shelterId === 'S-AIIMS' && n.item === 'JACKET_ADULT')!;
    expect(need.pledged).toBe(10);
  });
});
