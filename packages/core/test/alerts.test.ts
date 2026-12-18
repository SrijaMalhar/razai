import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { holdEndingAlert, redirectAlert } from '../src/alerts.js';
import { handleStream } from '../src/stream.js';
import type { RedirectSuggestion } from '../src/types.js';
import { bundles, freshLedger, seed } from './fixture.js';

describe('volunteer alert wording', () => {
  it('says what, where and that nothing changes until they choose, in English and Hindi', () => {
    const s = { volunteerId: 'V1', bundleId: 'B-1', fromShelterId: 'S1', toShelterId: 'S2', reason: '', extraKm: 1.2, createdAt: '', status: 'OPEN' } as RedirectSuggestion;
    const text = redirectAlert(s, { item: 'BLANKET', qty: 10 }, 'Yamuna Pushta shelter', 'Kashmere Gate shelter');
    expect(text).toContain('Yamuna Pushta shelter no longer needs your 10 blankets. Kashmere Gate shelter does (about 1.2 km extra).');
    expect(text).toContain('Nothing changes until you choose.');
    expect(text).toContain('10 कंबल नहीं चाहिए');
  });

  it('gives the hold end time in IST', () => {
    const text = holdEndingAlert({ id: 'B-7KQ2', holdExpiresAt: '2026-12-18T16:12:00Z' }, 'Gurudwara collection desk');
    expect(text).toContain('ends at 9:42 pm');
  });
});

describe('holds ending soon', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 3);
    await ctx.ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 100, actor: 'caretaker' });
  });
  afterAll(() => ctx.cleanup());

  it('warns once per hold, only near its end, and again after the bundle is claimed afresh', async () => {
    const { ledger, clock } = ctx;
    const [b] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V1', requestId: randomUUID() });
    expect(await ledger.holdsEndingSoon(6)).toEqual([]); // 20 minutes left
    clock.advanceMinutes(15);
    expect((await ledger.holdsEndingSoon(6)).map((x) => x.id)).toEqual([b!.id]);
    expect(await ledger.holdsEndingSoon(6)).toEqual([]); // already warned
    await ledger.release({ bundleId: b!.id, reason: 'RELEASED', actor: 'V1' });
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V2', requestId: randomUUID() });
    clock.advanceMinutes(16);
    expect((await ledger.holdsEndingSoon(6)).map((x) => x.holderId)).toEqual(['V2']);
  });

  it('tells each volunteer with a re-route suggestion, once per suggestion', async () => {
    const { ledger } = ctx;
    await ledger.setNeed({ shelterId: 'S-NZM', item: 'BLANKET', requested: 100, actor: 'caretaker' });
    const [b] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V3', requestId: randomUUID() });
    const before = (await ledger.snapshot()).needs.find((n) => n.shelterId === 'S-SKK' && n.item === 'BLANKET')!;
    const after = await ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 0, actor: 'caretaker' });
    const told: string[] = [];
    await handleStream(
      [{ eventName: 'MODIFY', oldImage: { kind: 'need', ...before }, newImage: { kind: 'need', ...after } }],
      { ledger, publish: async () => undefined, onSuggested: async (s) => void told.push(`${s.volunteerId}:${s.bundleId}`) },
    );
    expect(told).toContain(`V3:${b!.id}`);
  });
});
