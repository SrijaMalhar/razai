import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { freshLedger, seed, bundles } from './fixture.js';
import { checkBalance } from '../src/balance.js';

describe('bundle lifecycle', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 10);
    await ctx.ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 100, actor: 'caretaker' });
  });
  afterAll(async () => ctx.cleanup());

  it('returns a bundle to the pool when the 20-minute hold runs out', async () => {
    const { ledger, clock } = ctx;
    const [b] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V1', requestId: randomUUID() });

    clock.advanceMinutes(19);
    expect(await ledger.release({ bundleId: b!.id, reason: 'EXPIRED', actor: 'system' })).toBe(false);
    expect((await ledger.getBundle(b!.id))?.state).toBe('RESERVED');

    clock.advanceMinutes(2);
    expect(await ledger.sweepExpiredHolds()).toBe(1);
    const snap = await ledger.snapshot();
    expect(snap.bundles.find((x) => x.id === b!.id)?.state).toBe('AVAILABLE');
    expect(snap.volunteers.find((v) => v.id === 'V1')?.activeBundleId).toBeUndefined();
    expect(snap.needs.find((n) => n.shelterId === 'S-SKK')?.pledged).toBe(0);
    expect(checkBalance(snap).violations).toEqual([]);
    // Running the expiry again (EventBridge delivers at least once) changes nothing.
    expect(await ledger.release({ bundleId: b!.id, reason: 'EXPIRED', actor: 'system' })).toBe(false);
  });

  it('only accepts the right QR label at pickup', async () => {
    const { ledger } = ctx;
    const [b] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V2', requestId: randomUUID() });
    await expect(ledger.pickup({ bundleId: b!.id, scannedId: 'B-NOPE', volunteerId: 'V2', requestId: randomUUID() })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(ledger.pickup({ bundleId: b!.id, scannedId: b!.id, volunteerId: 'V3', requestId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_HOLDER' });
    // Typed on a phone keyboard: lower case, no dash, a stray space.
    const typed = ` ${b!.id.toLowerCase().replace('-', '')} `;
    const picked = await ledger.pickup({ bundleId: b!.id, scannedId: typed, volunteerId: 'V2', requestId: randomUUID() });
    expect(picked.state).toBe('IN_TRANSIT');
    expect(picked.expectedBy).toBeTruthy();
    // The caretaker sees an arrival time, before the point where the coordinator would be asked to check in.
    const [inc] = (await ledger.incomingFor('S-SKK')).filter((i) => i.bundleId === b!.id);
    expect(inc?.etaAt).toBeTruthy();
    expect(Date.parse(inc!.etaAt!)).toBeGreaterThanOrEqual(Date.parse(picked.pickedUpAt!));
    expect(Date.parse(inc!.etaAt!)).toBeLessThan(Date.parse(picked.expectedBy!));
  });

  it('verifies delivery only with the caretaker code, and locks after five wrong tries', async () => {
    const { ledger } = ctx;
    const [b] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V4', requestId: randomUUID() });
    await ledger.pickup({ bundleId: b!.id, scannedId: b!.id, volunteerId: 'V4', requestId: randomUUID() });
    const incoming = (await ledger.incomingFor('S-SKK')).find((i) => i.bundleId === b!.id)!;
    const wrong = incoming.code === '0000' ? '1111' : '0000';

    await expect(ledger.verifyWithCode({ bundleId: b!.id, volunteerId: 'V4', code: wrong, requestId: randomUUID() })).rejects.toMatchObject({ code: 'BAD_CODE' });
    const done = await ledger.verifyWithCode({ bundleId: b!.id, volunteerId: 'V4', code: incoming.code, requestId: randomUUID() });
    expect(done.state).toBe('VERIFIED');
    expect(done).not.toHaveProperty('codeHash');

    const snap = await ledger.snapshot();
    const need = snap.needs.find((n) => n.shelterId === 'S-SKK')!;
    expect(need.received).toBe(10);
    expect(snap.volunteers.find((v) => v.id === 'V4')?.activeBundleId).toBeUndefined();
    expect((await ledger.incomingFor('S-SKK')).some((i) => i.bundleId === b!.id)).toBe(false);
    expect(checkBalance(snap).violations).toEqual([]);

    // Lockout on a second bundle.
    const [c] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: c!.id, shelterId: 'S-SKK', volunteerId: 'V5', requestId: randomUUID() });
    await ledger.pickup({ bundleId: c!.id, scannedId: c!.id, volunteerId: 'V5', requestId: randomUUID() });
    const real = (await ledger.incomingFor('S-SKK')).find((i) => i.bundleId === c!.id)!.code;
    const bad = real === '9999' ? '9998' : '9999';
    for (let i = 0; i < 5; i++) {
      await expect(ledger.verifyWithCode({ bundleId: c!.id, volunteerId: 'V5', code: bad, requestId: randomUUID() })).rejects.toMatchObject({ code: 'BAD_CODE' });
    }
    await expect(ledger.verifyWithCode({ bundleId: c!.id, volunteerId: 'V5', code: real, requestId: randomUUID() })).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
    // The caretaker can still confirm from their portal.
    const confirmed = await ledger.caretakerConfirm({ bundleId: c!.id, shelterId: 'S-SKK', actor: 'caretaker', requestId: randomUUID() });
    expect(confirmed.state).toBe('VERIFIED');
  });

  it('counts a delivery once even if volunteer and caretaker confirm at the same moment', async () => {
    const { ledger } = ctx;
    const [b] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V6', requestId: randomUUID() });
    await ledger.pickup({ bundleId: b!.id, scannedId: b!.id, volunteerId: 'V6', requestId: randomUUID() });
    const code = (await ledger.incomingFor('S-SKK')).find((i) => i.bundleId === b!.id)!.code;
    const before = (await ledger.snapshot()).needs.find((n) => n.shelterId === 'S-SKK')!.received;
    const results = await Promise.allSettled([
      ledger.verifyWithCode({ bundleId: b!.id, volunteerId: 'V6', code, requestId: randomUUID() }),
      ledger.caretakerConfirm({ bundleId: b!.id, shelterId: 'S-SKK', actor: 'caretaker', requestId: randomUUID() }),
      ledger.caretakerConfirm({ bundleId: b!.id, shelterId: 'S-SKK', actor: 'caretaker', requestId: randomUUID() }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const snap = await ledger.snapshot();
    expect(snap.needs.find((n) => n.shelterId === 'S-SKK')!.received).toBe(before + 10);
    expect(checkBalance(snap).violations).toEqual([]);
  });

  it('frees the volunteer on hand-over and counts it only after the caretaker confirms', async () => {
    const { ledger } = ctx;
    const [b] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V7', requestId: randomUUID() });
    await ledger.pickup({ bundleId: b!.id, scannedId: b!.id, volunteerId: 'V7', requestId: randomUUID() });
    await ledger.handOver({ bundleId: b!.id, volunteerId: 'V7', requestId: randomUUID() });
    let snap = await ledger.snapshot();
    expect(snap.volunteers.find((v) => v.id === 'V7')?.activeBundleId).toBeUndefined();
    const report = checkBalance(snap);
    expect(report.violations).toEqual([]);
    const received = snap.needs.find((n) => n.shelterId === 'S-SKK')!.received;
    await ledger.caretakerConfirm({ bundleId: b!.id, shelterId: 'S-SKK', actor: 'caretaker', requestId: randomUUID() });
    snap = await ledger.snapshot();
    expect(snap.needs.find((n) => n.shelterId === 'S-SKK')!.received).toBe(received + 10);
  });
});
