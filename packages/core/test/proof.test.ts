import { randomUUID, createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { driveRoot, leafOf, proofFor, publicSteps, rootFrom } from '../src/proof.js';
import { sealOf, verifyCustody } from '../src/custody.js';
import { buildNightReport } from '../src/report.js';
import { SeededForecasts } from '../src/forecast.js';
import type { LedgerEvent } from '../src/types.js';
import { freshLedger, seed } from './fixture.js';

const fakeSeal = (i: number) => createHash('sha256').update(`seal-${i}`).digest('hex');
const drive = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `B-${String(i).padStart(4, '0')}`, seal: fakeSeal(i) }));

describe('the drive root', () => {
  it.each([1, 2, 3, 4, 5, 7, 8, 13, 64, 100, 257, 1000])('every one of %i bundles has a short path to the same root', (n) => {
    const bundles = drive(n);
    const { root, bundles: count } = driveRoot(bundles);
    expect(count).toBe(n);
    expect(root).toMatch(/^[0-9a-f]{64}$/);
    for (const b of bundles) {
      const path = proofFor(bundles, b.id)!;
      expect(path.length).toBeLessThanOrEqual(Math.ceil(Math.log2(n)));
      expect(rootFrom(b.id, b.seal, path)).toBe(root);
    }
  });

  it('is the leaf itself for a drive of one bundle', () => {
    expect(driveRoot(drive(1)).root).toBe(leafOf('B-0000', fakeSeal(0)));
  });

  it('does not depend on the order the bundles are listed in', () => {
    const bundles = drive(37);
    expect(driveRoot([...bundles].reverse()).root).toBe(driveRoot(bundles).root);
  });

  it.each([0, 1, 18, 36])('changes when bundle %i of 37 gets a different seal, and its old path no longer lands on the new root', (i) => {
    const bundles = drive(37);
    const before = driveRoot(bundles).root;
    const path = proofFor(bundles, bundles[i]!.id)!;
    const changed = bundles.map((b, j) => (j === i ? { ...b, seal: fakeSeal(999) } : b));
    const after = driveRoot(changed).root;
    expect(after).not.toBe(before);
    expect(rootFrom(bundles[i]!.id, fakeSeal(999), path)).not.toBe(before);
  });

  it('does not accept a seal under another bundle id', () => {
    const bundles = drive(9);
    const { root } = driveRoot(bundles);
    expect(rootFrom('B-0001', bundles[0]!.seal, proofFor(bundles, 'B-0000')!)).not.toBe(root);
  });

  it('leaves out bundles that were never sealed, and has no path for them', () => {
    const bundles = [...drive(4), { id: 'B-OLD' }];
    expect(driveRoot(bundles).bundles).toBe(4);
    expect(proofFor(bundles, 'B-OLD')).toBeUndefined();
    expect(driveRoot([]).root).toBe('');
  });
});

describe('public steps', () => {
  function chain(n: number): LedgerEvent[] {
    let prev = '';
    const types = ['BUNDLE_LOGGED', 'CLAIMED', 'PICKED_UP', 'VERIFIED'] as const;
    return Array.from({ length: n }, (_, i) => {
      const e: LedgerEvent = { id: `e${i}`, driveId: 'd', type: types[i % 4]!, at: `2026-12-18T15:0${i}:00.000Z`, actor: 'V1', bundleId: 'B-1', item: 'BLANKET', qty: 10, prev };
      e.seal = sealOf(prev, e);
      prev = e.seal;
      return e;
    });
  }

  it('keeps exactly what each seal covers, in chain order, and drops steps that are not custody', () => {
    const events = chain(4);
    const noise: LedgerEvent = { id: 'n', driveId: 'd', type: 'REDIRECT_SUGGESTED', at: events[1]!.at, actor: 'system', bundleId: 'B-1' };
    const steps = publicSteps([events[3]!, noise, events[0]!, events[2]!, events[1]!]);
    expect(steps.map((s) => s.seal)).toEqual(events.map((e) => e.seal));
    for (const s of steps) expect(Object.keys(s).sort()).toEqual(['actor', 'at', 'bundleId', 'detail', 'item', 'prev', 'qty', 'seal', 'shelterId', 'type'].sort());
    for (const s of steps) expect(sealOf(s.prev, s)).toBe(s.seal);
  });

  it('follows the chain even when two steps share a time', () => {
    const events = chain(3).map((e) => ({ ...e }));
    // Re-seal with one timestamp for all three.
    let prev = '';
    for (const e of events) {
      e.at = '2026-12-18T15:00:00.000Z';
      e.prev = prev;
      e.seal = sealOf(prev, e);
      prev = e.seal;
    }
    expect(publicSteps([...events].reverse()).map((s) => s.seal)).toEqual(events.map((e) => e.seal));
  });
});

describe('a donor page with proof', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 2);
    await ctx.ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 100, actor: 'caretaker' });
  });
  afterAll(() => ctx.cleanup());

  it('carries every sealed step and a path to the drive root, and the root matches the night report', async () => {
    const { ledger } = ctx;
    const donation = await ledger.openDonation({ pointId: 'P-GURUDWARA' });
    const a = await ledger.logBundle({ pointId: 'P-GURUDWARA', item: 'BLANKET', qty: 10, actor: 'desk', donationCode: donation.code });
    await ledger.logBundle({ pointId: 'P-GURUDWARA', item: 'BLANKET', qty: 10, actor: 'desk', donationCode: donation.code });
    // Other donors' bundles in the same drive, so the root covers more than this donation.
    for (let i = 0; i < 5; i++) await ledger.logBundle({ pointId: 'P-HOSTEL', item: 'BLANKET', qty: 5, actor: 'desk' });
    await ledger.claim({ bundleId: a!.id, shelterId: 'S-SKK', volunteerId: 'V1', requestId: randomUUID() });
    await ledger.pickup({ bundleId: a!.id, scannedId: a!.id, volunteerId: 'V1', requestId: randomUUID() });
    const code = (await ledger.incomingFor('S-SKK')).find((i) => i.bundleId === a!.id)!.code;
    await ledger.verifyWithCode({ bundleId: a!.id, volunteerId: 'V1', code, requestId: randomUUID() });

    const view = await ledger.trackDonation(donation.code);
    expect(view.root?.bundles).toBe(7);
    for (const b of view.bundles) {
      const chain = b.chain!;
      expect(chain.length).toBe(b.custody.steps);
      const head = chain[chain.length - 1]!.seal;
      expect(rootFrom(b.id, head, b.proof!)).toBe(view.root!.root);
      expect(verifyCustody({ id: b.id, state: b.stage === 'DELIVERED' ? 'VERIFIED' : 'AVAILABLE', shelterId: b.stage === 'DELIVERED' ? 'S-SKK' : undefined, item: b.item, qty: b.qty, seal: head }, chain.map((s, i) => ({ ...s, id: `${i}`, driveId: 'test' }))).intact).toBe(true);
    }
    expect(view.bundles.find((b) => b.id === a!.id)!.chain!.map((s) => s.type)).toEqual(['BUNDLE_LOGGED', 'CLAIMED', 'PICKED_UP', 'VERIFIED']);

    const report = await buildNightReport(ledger, new SeededForecasts({}));
    expect(report.custody.root).toBe(view.root!.root);
  });
});
