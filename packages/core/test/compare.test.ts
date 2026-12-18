import { describe, expect, it } from 'vitest';
import { compareCoordination, seedDemo } from '../src';
import { freshLedger } from './fixture';

describe('group chat vs Razai replay', () => {
  it('on the demo drive, Razai never over-delivers and meets at least as much need', async () => {
    const { ledger } = await freshLedger();
    await seedDemo(ledger, { profiles: false });
    const c = compareCoordination(await ledger.snapshot(), { now: new Date().toISOString(), forecasts: {} });
    expect(c.trips).toBeGreaterThan(0);
    expect(c.razai.overDelivered).toBe(0);
    expect(c.razai.wastedTrips).toBe(0);
    expect(c.razai.metPct).toBeGreaterThanOrEqual(c.chat.metPct);
    expect(c.razai.missed).toBeLessThanOrEqual(c.chat.missed);
    console.log(JSON.stringify({ trips: c.trips, chat: { ...c.chat, perNeed: undefined, steps: undefined }, razai: { ...c.razai, perNeed: undefined, steps: undefined } }));
  });

  it('keeps a trip-by-trip log that adds up to the totals, for the replay', async () => {
    const { ledger } = await freshLedger();
    await seedDemo(ledger, { profiles: false });
    const c = compareCoordination(await ledger.snapshot(), { now: new Date().toISOString(), forecasts: {} });
    for (const mode of [c.chat, c.razai]) {
      const made = mode.steps.filter((s) => s.shelterId);
      expect(made.length).toBe(mode.tripsMade);
      expect(mode.steps.filter((s) => s.wasted).length).toBe(mode.wastedTrips);
      // Replaying every step gives the same deliveries as the final tally.
      for (const n of mode.perNeed) {
        const sum = made.filter((s) => s.shelterId === n.shelterId && s.item === n.item).reduce((t, s) => t + s.qty, 0);
        expect(sum).toBe(n.delivered);
      }
      expect(mode.kmRidden).toBeCloseTo(made.reduce((t, s) => t + s.km, 0), 0);
    }
    expect(c.razai.kmWasted).toBe(0);
    expect(c.chat.kmWasted).toBeLessThanOrEqual(c.chat.kmRidden);
  });
});
