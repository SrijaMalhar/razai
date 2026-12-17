import { describe, expect, it } from 'vitest';
import { rushTest, seedDemo } from '../src';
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
    const after = await ledger.snapshot();
    expect(after.bundles.every((b) => b.state === 'AVAILABLE')).toBe(true);
  });

  it('refuses to run on real donations', async () => {
    const { ledger } = await freshLedger();
    await ledger.putPoint({ id: 'P-1', name: 'Desk', lat: 28.6, lng: 77.2, seeded: false } as never);
    await ledger.logBundle({ pointId: 'P-1', item: 'BLANKET', qty: 10, actor: 'coord', seeded: false });
    await expect(rushTest(ledger, { volunteers: 10, now: () => new Date().toISOString(), forecasts: {}, runId: 't2' })).rejects.toThrow(/demo drive/);
  });
});
