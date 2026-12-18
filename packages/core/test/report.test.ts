import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { freshLedger, seed, bundles } from './fixture.js';
import { SeededForecasts } from '../src/forecast.js';
import { buildNightReport } from '../src/report.js';

describe('night report', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 2);
    await ctx.ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 20, actor: 'caretaker' });
  });
  afterAll(async () => ctx.cleanup());

  it('counts what each shelter got, when, and whether it beat the coldest hour, without naming anyone', async () => {
    const { ledger, clock } = ctx;
    const [a, b] = await bundles(ledger, 2);
    for (const [x, v] of [[a!, 'V1'], [b!, 'V2']] as const) {
      await ledger.claim({ bundleId: x.id, shelterId: 'S-SKK', volunteerId: v, requestId: randomUUID() });
      await ledger.pickup({ bundleId: x.id, scannedId: x.id, volunteerId: v, requestId: randomUUID() });
    }
    const code = (await ledger.incomingFor('S-SKK')).find((i) => i.bundleId === a!.id)!.code;
    await ledger.verifyWithCode({ bundleId: a!.id, volunteerId: 'V1', code, requestId: randomUUID() });

    // The test clock says 9 PM; the seeded night is coldest at 5 AM.
    const report = await buildNightReport(ledger, new SeededForecasts({ 'S-SKK': 5 }, clock.now), clock.now());
    const skk = report.shelters.find((s) => s.id === 'S-SKK')!;
    expect(skk).toMatchObject({ asked: 20, received: 10, onTheWay: 10, beforeColdest: 10 });
    expect(skk.deliveries).toHaveLength(1);
    expect(skk.forecast?.coldestC).toBe(5);
    expect(report.totals).toMatchObject({ verified: 10, onTheWay: 10 });
    expect(report.beforeColdest).toEqual({ items: 10, of: 10 });
    expect(report.custody).toMatchObject({ broken: 0, unsealed: 0 });
    expect(report.seeded).toBe(true);
    // A shelter with no forecast says so rather than guessing.
    expect(report.shelters.find((s) => s.id === 'S-NZM')?.forecast).toBeUndefined();

    const text = JSON.stringify(report);
    for (const who of ['V1', 'V2', 'Volunteer 1', 'caretaker', 'codeHash']) expect(text).not.toContain(who);
  });
});
