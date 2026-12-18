import { describe, expect, it } from 'vitest';
import { rushTest, seedDemo } from '../src';
import { percentiles } from '../src/rush.js';
import { freshLedger } from './fixture';

describe('rush test', () => {
  it('50 test volunteers at once: one holder per bundle, nothing over-promised, stock balances, holds given back', async () => {
    const { ledger } = await freshLedger();
    await seedDemo(ledger, { profiles: false });
    const r = await rushTest(ledger, { volunteers: 50, now: () => new Date().toISOString(), forecasts: {}, runId: 't1' });
    expect(r.taps).toBeGreaterThanOrEqual(50);
    expect(r.won).toBeGreaterThan(0);
    expect(r.won + r.lostRace + r.needFilled + r.busy + r.failed).toBe(r.taps);
    expect(r.failed).toBe(0);
    expect(r.doubleBooked).toBe(0);
    expect(r.overPromised).toBe(0);
    expect(r.balancedDuring).toBe(true);
    expect(r.balancedAfter).toBe(true);
    expect(r.released).toBe(r.won);
    // 10 phones lost the answer and sent the same claim again; still one holder per bundle.
    expect(r.resent).toBe(10);
    expect(r.claimMs.p50).toBeGreaterThan(0);
    expect(r.claimMs.p99).toBeGreaterThanOrEqual(r.claimMs.p50);
    expect(r.claimMs.max).toBeGreaterThanOrEqual(r.claimMs.p99);
    const after = await ledger.snapshot();
    expect(after.bundles.every((b) => b.state === 'AVAILABLE')).toBe(true);
  });

  it('runs the first wave again without the transaction, on throwaway copies, and shows the double-booking it would cause', async () => {
    const { ledger } = await freshLedger();
    await seedDemo(ledger, { profiles: false });
    const before = await ledger.snapshot();
    const r = await rushTest(ledger, { volunteers: 50, now: () => new Date().toISOString(), forecasts: {}, runId: 't3' });
    expect(r.naive).toBeDefined();
    const n = r.naive!;
    expect(n.taps).toBe(50);
    // Same taps, no condition: more people are told "yours" than there are bundles.
    expect(n.told).toBeGreaterThan(n.doubleBooked);
    expect(n.doubleBooked).toBeGreaterThan(0);
    expect(n.extraPromises).toBeGreaterThan(0);
    expect(r.doubleBooked).toBe(0);
    // The copies are gone and the real bundles are untouched.
    const after = await ledger.snapshot();
    expect(after.bundles.map((b) => [b.id, b.state])).toEqual(before.bundles.map((b) => [b.id, b.state]));
  });

  it('does not blame the rush for a need that was lowered mid-route before it started', async () => {
    const { ledger } = await freshLedger();
    await seedDemo(ledger, { profiles: false });
    const snap = await ledger.snapshot();
    const need = snap.needs.find((n) => n.remaining > 0)!;
    const bundle = snap.bundles.find((b) => b.state === 'AVAILABLE' && b.item === need.item)!;
    await ledger.ensureVolunteer('v-early', 'Early volunteer');
    await ledger.claim({ bundleId: bundle.id, shelterId: need.shelterId, volunteerId: 'v-early', requestId: 'early-1' });
    await ledger.setNeed({ shelterId: need.shelterId, item: need.item, requested: 0, actor: 'caretaker' });
    const r = await rushTest(ledger, { volunteers: 30, now: () => new Date().toISOString(), forecasts: {}, runId: 't3' });
    expect(r.overBefore).toBe(1);
    expect(r.overPromised).toBe(0);
    expect(r.doubleBooked).toBe(0);
  });

  it('refuses to run on real donations', async () => {
    const { ledger } = await freshLedger();
    await ledger.putPoint({ id: 'P-1', name: 'Desk', lat: 28.6, lng: 77.2, seeded: false } as never);
    await ledger.logBundle({ pointId: 'P-1', item: 'BLANKET', qty: 10, actor: 'coord', seeded: false });
    await expect(rushTest(ledger, { volunteers: 10, now: () => new Date().toISOString(), forecasts: {}, runId: 't2' })).rejects.toThrow(/demo drive/);
  });
});

describe('claim timing', () => {
  it('reads p50 and p99 by nearest rank', () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentiles(xs)).toEqual({ p50: 50, p99: 99, max: 100 });
    expect(percentiles([7])).toEqual({ p50: 7, p99: 7, max: 7 });
    expect(percentiles([])).toEqual({ p50: 0, p99: 0, max: 0 });
  });
});
