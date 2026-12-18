/**
 * Property test: random nights. Volunteers claim, give back, let holds lapse, pick up (sometimes with the wrong label),
 * deliver (sometimes with the wrong code), hand over, and retry taps with the same request id, while caretakers change
 * their needs, several things at once. After every round the ledger's rules must still hold:
 *  - intake totals equal the sum of bundle states, per item
 *  - every need agrees with the bundles pointed at it, and nothing goes negative
 *  - no volunteer holds two runs, and no bundle has two holders
 *  - a verified bundle never changes again
 * Any error that is not one of the ledger's own refusals fails the test.
 * Each night is reproducible from its seed.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkBalance } from '../src/balance.js';
import { RazaiError } from '../src/errors.js';
import type { Ledger } from '../src/ledger.js';
import type { Bundle, Item } from '../src/types.js';
import { freshLedger, seed } from './fixture.js';

/** Small, fast, seedable PRNG (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(xs: T[]): T | undefined => (xs.length ? xs[Math.floor(next() * xs.length)] : undefined),
    chance: (p: number) => next() < p,
  };
}

const SHELTERS = ['S-SKK', 'S-NZM', 'S-AIIMS'];
const ITEMS: Item[] = ['BLANKET', 'JACKET_CHILD'];
const VOLUNTEERS = ['V1', 'V2', 'V3', 'V4', 'V5', 'V6'];

async function night(seedNo: number, rounds: number) {
  const r = rng(seedNo);
  const { ledger, clock, cleanup } = await freshLedger();
  const stats = { ops: 0, refused: 0, claimed: 0, verified: 0, retried: 0 };
  try {
    await seed(ledger, VOLUNTEERS.length);
    for (const s of SHELTERS) for (const item of ITEMS) await ledger.setNeed({ shelterId: s, item, requested: 10 + r.int(40), actor: 'caretaker' });
    for (let i = 0; i < 14; i++) {
      await ledger.logBundle({
        id: `B-${seedNo}-${i}`,
        pointId: r.chance(0.5) ? 'P-HOSTEL' : 'P-GURUDWARA',
        item: r.pick(ITEMS)!,
        qty: 1 + r.int(12),
        actor: 'coordinator',
        seeded: true,
      });
    }

    const verifiedOnce = new Map<string, string>(); // bundleId -> verifiedAt
    const lastRequest = new Map<string, { op: string; args: Record<string, unknown> }>();

    for (let round = 0; round < rounds; round++) {
      const snap = await ledger.snapshot();
      const by = (state: Bundle['state']) => snap.bundles.filter((b) => b.state === state);
      const ops: (() => Promise<unknown>)[] = [];
      const width = 1 + r.int(4);
      for (let k = 0; k < width; k++) {
        const roll = r.next();
        const v = r.pick(VOLUNTEERS)!;
        if (roll < 0.3) {
          const b = r.pick(by('AVAILABLE'));
          if (!b) continue;
          // Sometimes two people go for the same bundle in the same round.
          const args = { bundleId: b.id, shelterId: r.pick(SHELTERS)!, volunteerId: v, requestId: randomUUID() };
          lastRequest.set(v, { op: 'claim', args });
          ops.push(() => ledger.claim(args).then(() => stats.claimed++));
        } else if (roll < 0.38) {
          const b = r.pick(by('RESERVED'));
          if (b) ops.push(() => ledger.release({ bundleId: b.id, reason: 'RELEASED', actor: b.holderId! }));
        } else if (roll < 0.43) {
          // A hold lapses: time passes and the timer fires (it may fire twice; that must be harmless).
          const b = r.pick(by('RESERVED'));
          if (b) {
            clock.advanceMinutes(21);
            ops.push(() => ledger.release({ bundleId: b.id, reason: 'EXPIRED', actor: 'system' }));
            ops.push(() => ledger.release({ bundleId: b.id, reason: 'EXPIRED', actor: 'system' }));
          }
        } else if (roll < 0.58) {
          const b = r.pick(by('RESERVED'));
          if (!b) continue;
          const wrong = r.chance(0.2);
          const holder = r.chance(0.9) ? b.holderId! : v;
          const args = { bundleId: b.id, scannedId: wrong ? 'B-NOPE' : b.id, volunteerId: holder, requestId: randomUUID() };
          lastRequest.set(holder, { op: 'pickup', args });
          ops.push(() => ledger.pickup(args));
        } else if (roll < 0.72) {
          const b = r.pick(by('IN_TRANSIT'));
          if (!b) continue;
          const incoming = (await ledger.incomingFor(b.shelterId!)).find((i) => i.bundleId === b.id);
          const code = r.chance(0.8) && incoming ? incoming.code : '0000';
          const args = { bundleId: b.id, volunteerId: b.holderId!, code, requestId: randomUUID() };
          lastRequest.set(b.holderId!, { op: 'verify', args });
          ops.push(() => ledger.verifyWithCode(args));
        } else if (roll < 0.78) {
          const b = r.pick(by('IN_TRANSIT'));
          if (b) ops.push(() => ledger.handOver({ bundleId: b.id, volunteerId: b.holderId!, requestId: randomUUID() }));
        } else if (roll < 0.84) {
          const b = r.pick(by('HANDED_OVER'));
          if (b) ops.push(() => ledger.caretakerConfirm({ bundleId: b.id, shelterId: b.shelterId!, actor: 'caretaker', requestId: randomUUID() }));
        } else if (roll < 0.94) {
          // A caretaker changes their need, up or down, possibly below what is already on the way.
          const s = r.pick(SHELTERS)!;
          const item = r.pick(ITEMS)!;
          ops.push(() => ledger.setNeed({ shelterId: s, item, requested: r.int(50), actor: 'caretaker', requestId: randomUUID() }));
        } else {
          // The phone lost the answer and sends the very same request again.
          const last = lastRequest.get(v);
          if (!last) continue;
          stats.retried++;
          const a = last.args as never;
          ops.push(() => (last.op === 'claim' ? ledger.claim(a) : last.op === 'pickup' ? ledger.pickup(a) : ledger.verifyWithCode(a)));
        }
      }

      const results = await Promise.allSettled(ops.map((op) => op()));
      for (const res of results) {
        stats.ops++;
        if (res.status === 'rejected') {
          // Refusals are the ledger doing its job; anything else is a bug.
          if (!(res.reason instanceof RazaiError)) throw res.reason;
          stats.refused++;
        }
      }

      const after = await ledger.snapshot();
      const report = checkBalance(after);
      expect(report.violations, `seed ${seedNo}, round ${round}`).toEqual([]);
      const holders = new Map<string, number>();
      for (const b of after.bundles) {
        if (b.qty < 1) throw new Error(`seed ${seedNo}: bundle ${b.id} has quantity ${b.qty}`);
        if (b.state === 'RESERVED' || b.state === 'IN_TRANSIT') holders.set(b.holderId!, (holders.get(b.holderId!) ?? 0) + 1);
        if (b.state === 'VERIFIED') {
          const seen = verifiedOnce.get(b.id);
          if (seen && seen !== b.verifiedAt) throw new Error(`seed ${seedNo}: ${b.id} was verified twice`);
          verifiedOnce.set(b.id, b.verifiedAt!);
        } else if (verifiedOnce.has(b.id)) {
          throw new Error(`seed ${seedNo}: ${b.id} left VERIFIED for ${b.state}`);
        }
      }
      for (const [v, n] of holders) expect(n, `seed ${seedNo}: ${v} holds ${n} runs`).toBe(1);
      for (const n of after.needs) {
        expect(n.pledged).toBeGreaterThanOrEqual(0);
        expect(n.received).toBeGreaterThanOrEqual(0);
      }
    }
    // Every bundle's chain of custody still checks out after all those races and retries.
    const audit = await ledger.auditCustody();
    expect(audit.broken, `seed ${seedNo}: custody`).toEqual([]);
    expect(audit.unsealed).toBe(0);
    stats.verified = verifiedOnce.size;
    return stats;
  } finally {
    await cleanup();
  }
}

describe('random nights (property test)', () => {
  it('keeps every ledger rule after every round, across seeded random nights', async () => {
    const totals = { ops: 0, refused: 0, claimed: 0, verified: 0, retried: 0 };
    for (const s of [11, 23, 37, 41, 59, 73]) {
      const st = await night(s, 60);
      for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += st[k];
    }
    // The nights must actually exercise the ledger, not just refuse everything.
    expect(totals.claimed).toBeGreaterThan(20);
    expect(totals.verified).toBeGreaterThan(5);
    expect(totals.refused).toBeGreaterThan(0);
    console.log(`[property] ${totals.ops} operations, ${totals.claimed} claims, ${totals.verified} verified, ${totals.refused} refused, ${totals.retried} retried`);
  }, 180_000);
});
