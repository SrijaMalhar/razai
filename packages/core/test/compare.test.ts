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
    console.log(JSON.stringify({ trips: c.trips, chat: { ...c.chat, perNeed: undefined }, razai: { ...c.razai, perNeed: undefined } }));
  });
});
