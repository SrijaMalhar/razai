import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { freshLedger, seed } from './fixture.js';
import { newDonationCode, normalizeDonationCode } from '../src/codes.js';
import { checkBalance } from '../src/balance.js';

describe('donations a donor can follow', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 3);
    await ctx.ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 100, actor: 'caretaker' });
  });
  afterAll(async () => ctx.cleanup());

  it('reads a typed code with or without dashes and capitals', () => {
    const code = newDonationCode();
    expect(code).toMatch(/^D-[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    expect(normalizeDonationCode(code.toLowerCase().replace(/-/g, ' '))).toBe(code);
    expect(normalizeDonationCode(code.slice(2).replace('-', ''))).toBe(code);
    expect(normalizeDonationCode('D-12')).toBeUndefined();
  });

  it('follows each bundle from the desk to the shelter, without saying who carried it', async () => {
    const { ledger } = ctx;
    const donation = await ledger.openDonation({ pointId: 'P-GURUDWARA' });
    const retried = randomUUID();
    const [a, b] = [
      await ledger.logBundle({ pointId: 'P-GURUDWARA', item: 'BLANKET', qty: 10, actor: 'c', donationCode: donation.code, donorEmail: 'donor@example.com', requestId: retried }),
      await ledger.logBundle({ pointId: 'P-GURUDWARA', item: 'BLANKET', qty: 10, actor: 'c', donationCode: donation.code }),
    ];
    // The desk's phone sends the first one again after a dropped connection: still two bundles.
    await ledger.logBundle({ pointId: 'P-GURUDWARA', item: 'BLANKET', qty: 10, actor: 'c', donationCode: donation.code, requestId: retried });

    let view = await ledger.trackDonation(donation.code.toLowerCase());
    expect(view.point).toBe('Gurudwara');
    expect(view.bundles.map((x) => x.stage)).toEqual(['AT_DESK', 'AT_DESK']);

    await ledger.claim({ bundleId: a!.id, shelterId: 'S-SKK', volunteerId: 'V1', requestId: randomUUID() });
    view = await ledger.trackDonation(donation.code);
    expect(view.bundles.find((x) => x.id === a!.id)).toMatchObject({ stage: 'CLAIMED', shelter: 'Sarai Kale Khan' });

    await ledger.pickup({ bundleId: a!.id, scannedId: a!.id, volunteerId: 'V1', requestId: randomUUID() });
    const incoming = (await ledger.incomingFor('S-SKK')).find((i) => i.bundleId === a!.id)!;
    await ledger.verifyWithCode({ bundleId: a!.id, volunteerId: 'V1', code: incoming.code, requestId: randomUUID() });

    view = await ledger.trackDonation(donation.code);
    const delivered = view.bundles.find((x) => x.id === a!.id)!;
    expect(delivered.stage).toBe('DELIVERED');
    expect(delivered.deliveredAt).toBeTruthy();
    expect(view.bundles.find((x) => x.id === b!.id)?.stage).toBe('AT_DESK');

    // Public page: no volunteer's name, no email, no delivery code. The sealed steps carry the opaque account id
    // that went into each seal, so the donor's phone can recompute it, and nothing else about the person.
    const text = JSON.stringify(view);
    for (const secret of ['Volunteer 1', 'donor@example.com', 'holderId', 'codeHash', 'codeSalt', incoming.code]) expect(text).not.toContain(secret);
    expect(JSON.stringify(view.bundles.map(({ chain, ...rest }) => rest))).not.toContain('V1');
    expect(checkBalance(await ledger.snapshot()).violations).toEqual([]);
  });

  it('says plainly when a code is wrong', async () => {
    await expect(ctx.ledger.trackDonation('D-ZZZZ-ZZZZ')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(ctx.ledger.trackDonation('hello')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('will not add a bundle to a donation that does not exist', async () => {
    await expect(
      ctx.ledger.logBundle({ pointId: 'P-HOSTEL', item: 'BLANKET', qty: 10, actor: 'c', donationCode: 'D-ZZZZ-ZZZZ' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
