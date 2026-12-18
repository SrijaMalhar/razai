import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshLedger, seed } from './fixture.js';
import { RazaiService } from '../src/service.js';
import type { ForecastProvider } from '../src/forecast.js';

const noForecasts: ForecastProvider = { get: async () => ({}), cached: () => ({}) };

describe('needs entered on a shelter\'s behalf', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  let svc: RazaiService;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 2);
    svc = new RazaiService({ ledger: ctx.ledger, forecasts: noForecasts, publish: async () => undefined, now: ctx.clock.now });
  });
  afterAll(() => ctx.cleanup());

  it('logs a coordinator update as phoned in', async () => {
    const coordinator = { userId: 'C1', role: 'coordinator' as const, name: 'Coordinator' };
    await svc.call('setNeed', { shelterId: 'S-NZM', item: 'BLANKET', requested: 12 }, coordinator);
    const [latest] = await ctx.ledger.events(1);
    expect(latest!.type).toBe('NEED_SET');
    expect(latest!.detail).toContain('phoned in');
  });

  it('keeps a caretaker update plain', async () => {
    ctx.clock.advanceMinutes(1); // the test clock stands still; give this event its own time so it sorts last
    const caretaker = { userId: 'K1', role: 'caretaker' as const, name: 'Caretaker', shelterId: 'S-NZM' };
    await svc.call('setNeed', { item: 'BLANKET', requested: 10 }, caretaker);
    const [latest] = await ctx.ledger.events(1);
    expect(latest!.detail).toBe('was 12');
  });

  it('still refuses volunteers', async () => {
    const volunteer = { userId: 'V1', role: 'volunteer' as const, name: 'Volunteer 1' };
    await expect(svc.call('setNeed', { shelterId: 'S-NZM', item: 'BLANKET', requested: 1 }, volunteer)).rejects.toThrow();
  });
});
