import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { freshLedger, seed, bundles } from './fixture.js';
import { localClients } from '../src/table.js';

describe('chain of custody', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  const { doc } = localClients();
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 4);
    await ctx.ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 100, actor: 'caretaker' });
    await ctx.ledger.setNeed({ shelterId: 'S-NZM', item: 'BLANKET', requested: 100, actor: 'caretaker' });
  });
  afterAll(async () => ctx.cleanup());

  async function deliver(volunteerId: string) {
    const { ledger } = ctx;
    const [b] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId, requestId: randomUUID() });
    await ledger.pickup({ bundleId: b!.id, scannedId: b!.id, volunteerId, requestId: randomUUID() });
    const code = (await ledger.incomingFor('S-SKK')).find((i) => i.bundleId === b!.id)!.code;
    await ledger.verifyWithCode({ bundleId: b!.id, volunteerId, code, requestId: randomUUID() });
    return b!.id;
  }

  it('seals every step from logged to verified, including a hold that ran out', async () => {
    const { ledger, clock } = ctx;
    const [b] = await bundles(ledger, 1);
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V1', requestId: randomUUID() });
    clock.advanceMinutes(21);
    await ledger.sweepExpiredHolds();
    await ledger.claim({ bundleId: b!.id, shelterId: 'S-NZM', volunteerId: 'V2', requestId: randomUUID() });
    await ledger.pickup({ bundleId: b!.id, scannedId: b!.id, volunteerId: 'V2', requestId: randomUUID() });
    await ledger.handOver({ bundleId: b!.id, volunteerId: 'V2', requestId: randomUUID() });
    await ledger.caretakerConfirm({ bundleId: b!.id, shelterId: 'S-NZM', actor: 'caretaker', requestId: randomUUID() });

    const check = await ledger.custody(b!.id);
    // logged, claimed, expired, claimed, picked up, handed over, verified
    expect(check).toMatchObject({ intact: true, steps: 7 });
    expect(check.seal).toMatch(/^[0-9a-f]{12}$/);
  });

  it('catches a step edited straight in the database', async () => {
    const { ledger, table } = ctx;
    const id = await deliver('V3');
    const steps = await doc.send(new QueryCommand({ TableName: table, KeyConditionExpression: 'PK = :pk AND begins_with(SK, :e)', ExpressionAttributeValues: { ':pk': `BUNDLE#${id}`, ':e': 'EVT#' } }));
    const claimed = steps.Items!.find((i) => i.type === 'CLAIMED')!;
    // Someone rewrites history: the blankets "went" to Nizamuddin.
    await doc.send(new UpdateCommand({ TableName: table, Key: { PK: claimed.PK, SK: claimed.SK }, UpdateExpression: 'SET shelterId = :s', ExpressionAttributeValues: { ':s': 'S-NZM' } }));

    const check = await ledger.custody(id);
    expect(check.intact).toBe(false);
    expect(check.problem).toContain('claimed step');

    const audit = await ledger.auditCustody();
    expect(audit.broken.map((c) => c.bundleId)).toEqual([id]);
  });

  it('catches a bundle marked delivered without the steps to show for it', async () => {
    const { ledger, table } = ctx;
    const [b] = await bundles(ledger, 1);
    await doc.send(new UpdateCommand({ TableName: table, Key: { PK: `BUNDLE#${b!.id}`, SK: 'META' }, UpdateExpression: 'SET #s = :v', ExpressionAttributeNames: { '#s': 'state' }, ExpressionAttributeValues: { ':v': 'VERIFIED' } }));
    const check = await ledger.custody(b!.id);
    expect(check).toMatchObject({ intact: false });
    expect(check.problem).toContain('VERIFIED');
  });

  it('a donor sees the seal for each bundle', async () => {
    const { ledger } = ctx;
    const donation = await ledger.openDonation({ pointId: 'P-HOSTEL' });
    const b = await ledger.logBundle({ pointId: 'P-HOSTEL', item: 'BLANKET', qty: 10, actor: 'c', donationCode: donation.code });
    await ledger.claim({ bundleId: b.id, shelterId: 'S-SKK', volunteerId: 'V4', requestId: randomUUID() });
    const view = await ledger.trackDonation(donation.code);
    expect(view.bundles[0]!.custody).toMatchObject({ steps: 2, intact: true });
  });
});
