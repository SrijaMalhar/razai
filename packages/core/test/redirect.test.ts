import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { freshLedger, seed, bundles } from './fixture.js';
import { checkBalance } from '../src/balance.js';
import { detectEscalations } from '../src/escalations.js';

describe('need changes mid-route', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 5);
  });
  afterAll(async () => ctx.cleanup());

  it('suggests a new destination for runs that are no longer needed, and moves the pledge on accept', async () => {
    const { ledger } = ctx;
    await ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 30, actor: 'caretaker' });
    await ledger.setNeed({ shelterId: 'S-NZM', item: 'BLANKET', requested: 20, actor: 'caretaker' });
    const [a, b, c] = await bundles(ledger, 3);
    for (const [bundle, v] of [[a, 'V1'], [b, 'V2'], [c, 'V3']] as const) {
      await ledger.claim({ bundleId: bundle!.id, shelterId: 'S-SKK', volunteerId: v, requestId: randomUUID() });
      ctx.clock.advanceMinutes(1);
    }
    await ledger.pickup({ bundleId: c!.id, scannedId: c!.id, volunteerId: 'V3', requestId: randomUUID() });

    // A government truck arrives at Sarai Kale Khan: the caretaker cuts the blanket need to 10.
    const need = await ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 10, actor: 'caretaker' });
    expect(need.remaining).toBe(-20);

    let snap = await ledger.snapshot();
    expect(detectEscalations(snap, snap.takenAt, {}).some((e) => e.kind === 'OVER_PLEDGED')).toBe(true);

    const suggestions = await ledger.suggestRedirects({ shelterId: 'S-SKK', item: 'BLANKET' });
    expect(suggestions).toHaveLength(2);
    expect(new Set(suggestions.map((s) => s.toShelterId))).toEqual(new Set(['S-NZM']));
    // Runs still at the collection point are redirected first (newest first); the one already on the road keeps going.
    expect(suggestions.map((x) => x.bundleId)).toEqual([b!.id, a!.id]);

    for (const s of suggestions) await ledger.acceptRedirect({ volunteerId: s.volunteerId, bundleId: s.bundleId, requestId: randomUUID() });
    snap = await ledger.snapshot();
    const skk = snap.needs.find((n) => n.shelterId === 'S-SKK')!;
    const nzm = snap.needs.find((n) => n.shelterId === 'S-NZM')!;
    expect(skk).toMatchObject({ pledged: 10, remaining: 0 });
    expect(nzm).toMatchObject({ pledged: 20, remaining: 0 });
    expect(checkBalance(snap).violations).toEqual([]);
    // The new shelter's caretaker now sees the runs with fresh codes.
    expect((await ledger.incomingFor('S-NZM')).map((i) => i.bundleId).sort()).toEqual(suggestions.map((s) => s.bundleId).sort());
  });

  it("won't redirect into a shelter that filled up in the meantime", async () => {
    const { ledger } = ctx;
    await ledger.setNeed({ shelterId: 'S-AIIMS', item: 'THERMAL', requested: 10, actor: 'caretaker' });
    await ledger.setNeed({ shelterId: 'S-NZM', item: 'THERMAL', requested: 10, actor: 'caretaker' });
    const [a, b] = await bundles(ledger, 2, 'THERMAL', 10);
    await ledger.claim({ bundleId: a!.id, shelterId: 'S-AIIMS', volunteerId: 'V4', requestId: randomUUID() });
    await ledger.setNeed({ shelterId: 'S-AIIMS', item: 'THERMAL', requested: 0, actor: 'caretaker' });
    const [s] = await ledger.suggestRedirects({ shelterId: 'S-AIIMS', item: 'THERMAL' });
    expect(s?.toShelterId).toBe('S-NZM');
    // Before V4 accepts, V5 claims the last 10 thermals Nizamuddin needed.
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-NZM', volunteerId: 'V5', requestId: randomUUID() });
    await expect(ledger.acceptRedirect({ volunteerId: 'V4', bundleId: a!.id, requestId: randomUUID() })).rejects.toMatchObject({ code: 'NEED_FILLED' });
    expect(checkBalance(await ledger.snapshot()).violations).toEqual([]);
  });
});

describe('redirect edge cases', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 5);
  });
  afterAll(async () => ctx.cleanup());

  it("doesn't take bundles away from a shelter that raised its need again", async () => {
    const { ledger } = ctx;
    await ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 20, actor: 'caretaker' });
    await ledger.setNeed({ shelterId: 'S-NZM', item: 'BLANKET', requested: 50, actor: 'caretaker' });
    const [a] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: a!.id, shelterId: 'S-SKK', volunteerId: 'V1', requestId: randomUUID() });
    await ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 0, actor: 'caretaker' });
    const [s] = await ledger.suggestRedirects({ shelterId: 'S-SKK', item: 'BLANKET' });
    expect(s).toBeDefined();
    // Running the planner again (streams retry) doesn't double up.
    expect(await ledger.suggestRedirects({ shelterId: 'S-SKK', item: 'BLANKET' })).toHaveLength(0);
    // The caretaker changes their mind before the volunteer answers.
    await ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 20, actor: 'caretaker' });
    await expect(ledger.acceptRedirect({ volunteerId: 'V1', bundleId: a!.id, requestId: randomUUID() })).rejects.toMatchObject({ code: 'BAD_STATE' });
    const snap = await ledger.snapshot();
    expect(snap.bundles.find((b) => b.id === a!.id)?.shelterId).toBe('S-SKK');
    expect(checkBalance(snap).violations).toEqual([]);
  });
});
