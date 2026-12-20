import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bundles, freshLedger, seed } from './fixture.js';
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

describe('a volunteer who can\'t ride now', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  let svc: RazaiService;
  const ravi = { userId: 'V7', role: 'volunteer' as const, name: 'Ravi' };
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 4);
    await ctx.ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 40, actor: 'caretaker' });
    await bundles(ctx.ledger, 3);
    svc = new RazaiService({ ledger: ctx.ledger, forecasts: noForecasts, publish: async () => undefined, now: ctx.clock.now });
  });
  afterAll(() => ctx.cleanup());

  type Runs = { available: boolean; options: { bundleId: string; shelterId: string }[] };

  it('gets no runs offered and cannot claim while switched off', async () => {
    const on = (await svc.call('myRuns', {}, ravi)) as Runs;
    expect(on.available).toBe(true);
    expect(on.options.length).toBeGreaterThan(0);
    await svc.call('setAvailable', { available: false }, ravi);
    const off = (await svc.call('myRuns', {}, ravi)) as Runs;
    expect(off.available).toBe(false);
    expect(off.options).toEqual([]);
    const pick = on.options[0]!;
    await expect(svc.call('claim', { bundleId: pick.bundleId, shelterId: pick.shelterId, requestId: 'r-off' }, ravi)).rejects.toMatchObject({ code: 'BAD_STATE' });
  });

  it('can switch back on, and cannot switch off while holding a run', async () => {
    await svc.call('setAvailable', { available: true }, ravi);
    const runs = (await svc.call('myRuns', {}, ravi)) as Runs;
    const pick = runs.options[0]!;
    await svc.call('claim', { bundleId: pick.bundleId, shelterId: pick.shelterId, requestId: 'r-on' }, ravi);
    await expect(svc.call('setAvailable', { available: false }, ravi)).rejects.toMatchObject({ code: 'VOLUNTEER_BUSY' });
  });
});

describe('a shared demo account (the judge pass)', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  let svc: RazaiService;
  const guest = { userId: 'G-COORD', role: 'coordinator' as const, name: 'Guest coordinator', demo: true };
  const guestRider = { userId: 'V1', role: 'volunteer' as const, name: 'Guest volunteer', demo: true };
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 2);
    svc = new RazaiService({ ledger: ctx.ledger, forecasts: noForecasts, publish: async () => undefined, now: ctx.clock.now });
  });
  afterAll(() => ctx.cleanup());

  it('works the demo drive like any coordinator', async () => {
    const view = (await svc.call('dashboard', {}, guest)) as { snapshot: { shelters: unknown[] } };
    expect(view.snapshot.shelters).toHaveLength(3);
  });

  it('marks what it logs as demo data', async () => {
    const b = (await svc.call('logBundle', { pointId: 'P-HOSTEL', item: 'BLANKET', qty: 4, requestId: 'judge-1' }, guest)) as { seeded: boolean };
    expect(b.seeded).toBe(true);
  });

  it('never sends a receipt to an address someone typed', async () => {
    await expect(
      svc.call('logBundle', { pointId: 'P-HOSTEL', item: 'BLANKET', qty: 4, donorEmail: 'someone@example.org', requestId: 'judge-2' }, guest),
    ).rejects.toThrow(/receipts by email/);
  });

  it('cannot link a Telegram chat', async () => {
    await expect(svc.call('telegramLinkCode', {}, guestRider)).rejects.toThrow(/Telegram/);
  });

  it('is shut out the moment a real shelter is on the drive, reads included', async () => {
    await ctx.ledger.putShelter({ id: 'S-REAL', name: 'A real shelter', area: 'North', lat: 28.66, lng: 77.23, capacity: 40, occupancy: 30, hasChildren: false, hasElderly: false, seeded: false });
    await expect(svc.call('dashboard', {}, guest)).rejects.toThrow(/demo account/);
    await expect(svc.call('myRuns', {}, guestRider)).rejects.toThrow(/demo account/);
    await expect(svc.call('logBundle', { pointId: 'P-HOSTEL', item: 'BLANKET', qty: 1, requestId: 'judge-3' }, guest)).rejects.toThrow(/demo account/);
    // It can still ask who it is, so the screen can say why it is closed.
    expect(await svc.call('me', {}, guest)).toMatchObject({ role: 'coordinator' });
    // A real account is not affected.
    const real = { userId: 'C1', role: 'coordinator' as const, name: 'Coordinator' };
    await expect(svc.call('dashboard', {}, real)).resolves.toBeTruthy();
  });
});
