import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEMO, MinCostFlow, SeededForecasts, assignItem, coldAhead, planNight, seedDemo, suggestRuns, withPlannedRun } from '../src';
import { freshLedger } from './fixture';

/** A small seeded random generator, so every run of the suite checks the same nights. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

type Klass = { pointId: string; qty: number; bundleIds: string[] };
type Slot = { key: string; shelterId: string; remaining: number };

/** Every way to send each bundle to one slot or keep it at the desk; the best total that never over-fills. */
function bruteForce(classes: Klass[], slots: Slot[], perItem: (c: number, n: number) => number): number {
  const bundles = classes.flatMap((k, c) => k.bundleIds.map(() => c));
  let best = 0;
  const room = slots.map((s) => s.remaining);
  const walk = (i: number, total: number) => {
    if (i === bundles.length) {
      best = Math.max(best, total);
      return;
    }
    walk(i + 1, total);
    const c = bundles[i]!;
    const q = classes[c]!.qty;
    for (let n = 0; n < slots.length; n++) {
      const v = perItem(c, n);
      if (v <= 0 || room[n]! < q) continue;
      room[n]! -= q;
      walk(i + 1, total + v * q);
      room[n]! += q;
    }
  };
  walk(0, 0);
  return best;
}

function randomNight(r: () => number, sizes: number[]) {
  const C = 1 + Math.floor(r() * 3);
  const N = 1 + Math.floor(r() * 3);
  let id = 0;
  const classes: Klass[] = Array.from({ length: C }, (_, c) => ({
    pointId: `P${c}`,
    qty: sizes[Math.floor(r() * sizes.length)]!,
    bundleIds: Array.from({ length: 1 + Math.floor(r() * 3) }, () => `B${id++}`),
  }));
  const slots: Slot[] = Array.from({ length: N }, (_, n) => ({ key: `S${n}`, shelterId: `S${n}`, remaining: Math.floor(r() * 40) }));
  const values = classes.map(() => slots.map(() => (r() < 0.15 ? 0 : Math.round(r() * 1000) / 10)));
  return { classes, slots, perItem: (c: number, n: number) => values[c]![n]! };
}

describe('min-cost flow', () => {
  it('finds the most profitable flow and stops when nothing more pays', () => {
    // Two sources of 5, one sink of 7: the better source (profit 3) fills first, the other sends the last 2.
    const f = new MinCostFlow(5);
    f.add(0, 1, 5, 0);
    f.add(0, 2, 5, 0);
    f.add(1, 3, Infinity, -3);
    f.add(2, 3, Infinity, -1);
    f.add(3, 4, 7, 0);
    expect(f.run(0, 4)).toBeCloseTo(-(5 * 3 + 2 * 1));
  });

  it('sends nothing along a path that loses money', () => {
    const f = new MinCostFlow(3);
    f.add(0, 1, 4, 2);
    f.add(1, 2, 4, 0);
    expect(f.run(0, 2)).toBe(0);
  });
});

describe('assigning whole bundles', () => {
  it.each(Array.from({ length: 150 }, (_, i) => i + 1))('one bundle size: the plan is the proven best (night %i)', (seed) => {
    const { classes, slots, perItem } = randomNight(rng(seed), [10]);
    const r = assignItem(classes, slots, perItem);
    const best = bruteForce(classes, slots, perItem);
    expect(r.value).toBeCloseTo(best, 6);
    expect(r.bound).toBeCloseTo(best, 6);
  });

  it.each(Array.from({ length: 150 }, (_, i) => i + 1))('mixed sizes: the search finds the best plan and proves it (night %i)', (seed) => {
    const { classes, slots, perItem } = randomNight(rng(1000 + seed), [5, 10, 15]);
    const r = assignItem(classes, slots, perItem);
    const best = bruteForce(classes, slots, perItem);
    expect(r.value).toBeCloseTo(best, 6);
    expect(r.bound).toBeCloseTo(best, 6);
  });

  it('a night too big to search whole still gets a plan, with an honest bound', () => {
    const r = rng(77);
    let id = 0;
    const classes = Array.from({ length: 8 }, (_, c) => ({ pointId: `P${c}`, qty: [5, 10, 15, 20][c % 4]!, bundleIds: Array.from({ length: 12 }, () => `B${id++}`) }));
    const slots = Array.from({ length: 10 }, (_, n) => ({ key: `S${n}`, shelterId: `S${n}`, remaining: 37 + Math.floor(r() * 90) }));
    const values = classes.map(() => slots.map(() => Math.round(r() * 1000) / 10));
    const res = assignItem(classes, slots, (c, n) => values[c]![n]!);
    expect(res.value).toBeGreaterThan(0);
    expect(res.value).toBeLessThanOrEqual(res.bound + 1e-6);
    // The rounded plan stays close to what no plan can beat.
    expect(res.value).toBeGreaterThanOrEqual(res.bound * 0.9);
  });

  it.each(Array.from({ length: 50 }, (_, i) => i + 1))('never sends a shelter more than it still needs, and uses each bundle once (night %i)', (seed) => {
    const { classes, slots, perItem } = randomNight(rng(5000 + seed), [5, 10, 15]);
    const r = assignItem(classes, slots, perItem);
    const used = slots.map(() => 0);
    for (const { c, n } of r.at.values()) used[n]! += classes[c]!.qty;
    used.forEach((u, n) => expect(u).toBeLessThanOrEqual(slots[n]!.remaining));
    const all = classes.flatMap((k) => k.bundleIds);
    expect([...r.at.keys(), ...r.waiting].sort()).toEqual([...all].sort());
  });
});

describe('cold ahead', () => {
  const start = Date.parse('2026-12-18T22:00:00+05:30');
  const hours = [
    { start, tempC: 8 },
    { start: start + 3_600_000, tempC: 6 },
    { start: start + 7_200_000, tempC: 12 },
  ];
  it('counts degree-hours below 10°C still to come', () => {
    expect(coldAhead(hours, start)).toBeCloseTo(2 + 4 + 0);
  });
  it('counts a partly gone hour by the part that is left', () => {
    expect(coldAhead(hours, start + 30 * 60_000)).toBeCloseTo(1 + 4);
  });
  it('is zero once the night is over', () => {
    expect(coldAhead(hours, start + 4 * 3_600_000)).toBe(0);
  });
});

describe('planning the demo night', () => {
  async function demo(riders?: number) {
    const { ledger, clock } = await freshLedger();
    await seedDemo(ledger, { profiles: false });
    const snap = await ledger.snapshot();
    const forecasts = await new SeededForecasts(DEMO.seededLows, clock.now).get(snap.shelters);
    return { snap, plan: planNight(snap, { now: clock.now().toISOString(), forecasts, riders }), forecasts, now: clock.now().toISOString() };
  }

  it.each([1, 3, 6])('with %i riders: proven best, covers more of the cold than run-by-run ranking or a group chat', async (riders) => {
    const { plan } = await demo(riders);
    expect(plan.proven).toBe(true);
    expect(plan.gapPct).toBe(0);
    const { chat, ranked, frostline } = plan.outcomes;
    expect(frostline.coveredPct).toBeGreaterThanOrEqual(ranked.coveredPct);
    expect(frostline.coveredPct).toBeGreaterThan(chat.coveredPct);
    expect(frostline.beforeColdest).toBeGreaterThanOrEqual(ranked.beforeColdest);
    expect(frostline.wastedTrips).toBe(0);
    expect(frostline.delivered).toBeGreaterThanOrEqual(ranked.delivered);
    console.log(JSON.stringify({ riders, chat: chat.coveredPct, ranked: ranked.coveredPct, frostline: frostline.coveredPct, before: [chat.beforeColdest, ranked.beforeColdest, frostline.beforeColdest] }));
  });

  it('only plans bundles still at a desk, each once, to shelters that need that item, never past what they need', async () => {
    const { snap, plan } = await demo(6);
    const available = new Set(snap.bundles.filter((b) => b.state === 'AVAILABLE').map((b) => b.id));
    const ids = plan.trips.map((t) => t.bundleId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of [...ids, ...plan.waiting]) expect(available.has(id)).toBe(true);
    const sent = new Map<string, number>();
    for (const t of plan.trips) sent.set(`${t.shelterId}#${t.item}`, (sent.get(`${t.shelterId}#${t.item}`) ?? 0) + t.qty);
    for (const [k, q] of sent) {
      const need = snap.needs.find((n) => `${n.shelterId}#${n.item}` === k);
      expect(need).toBeDefined();
      expect(q).toBeLessThanOrEqual(need!.remaining);
    }
  });

  it('gives the same plan every time for the same night', async () => {
    const { snap, forecasts, now } = await demo(6);
    expect(planNight(snap, { now, forecasts, riders: 6 })).toEqual(planNight(snap, { now, forecasts, riders: 6 }));
  });

  it('lets the riders out in turn: no rider is on two runs at once', async () => {
    const { plan } = await demo(2);
    const departs = plan.trips.map((t) => Date.parse(t.departAt)).sort((a, b) => a - b);
    // With two riders, the third run can't leave before the first is back.
    expect(departs[2]).toBeGreaterThan(departs[0]!);
    for (const t of plan.trips) expect(Date.parse(t.arriveAt)).toBeGreaterThan(Date.parse(t.departAt));
  });

  it('marks each run against the coldest hour of its own shelter', async () => {
    const { plan } = await demo(1);
    for (const t of plan.trips) {
      const s = plan.shelters.find((x) => x.shelterId === t.shelterId)!;
      expect(t.beforeColdest).toBe(Date.parse(t.arriveAt) < Date.parse(s.coldestAt!));
    }
  });

  it('still plans with no forecast at all, and says the cold is assumed', async () => {
    const { snap, now } = await demo();
    const plan = planNight(snap, { now, forecasts: {}, riders: 3 });
    expect(plan.trips.length).toBeGreaterThan(0);
    expect(plan.shelters.every((s) => s.source === 'assumed')).toBe(true);
  });

  it('plans nothing when no shelter needs anything', async () => {
    const { snap, now, forecasts } = await demo();
    const plan = planNight({ ...snap, needs: snap.needs.map((n) => ({ ...n, remaining: 0 })) }, { now, forecasts, riders: 3 });
    expect(plan.trips).toEqual([]);
    expect(plan.outcomes.frostline.delivered).toBe(0);
  });
});

describe('the plan on a volunteer phone', () => {
  async function night() {
    const { ledger, clock } = await freshLedger();
    await seedDemo(ledger, { profiles: false });
    for (const name of DEMO.volunteers) await ledger.ensureVolunteer(`vol-${name}`, name);
    const snap = await ledger.snapshot();
    const forecasts = await new SeededForecasts(DEMO.seededLows, clock.now).get(snap.shelters);
    return { ledger, snap, forecasts, now: clock.now().toISOString() };
  }

  it('offers each free volunteer a different planned run, at the top of their list', async () => {
    const { snap, forecasts, now } = await night();
    const tops = DEMO.volunteers.map((name) => withPlannedRun(`vol-${name}`, snap, now, forecasts, [])[0]);
    for (const t of tops) expect(t?.planned).toBeDefined();
    expect(new Set(tops.map((t) => t!.bundleId)).size).toBe(DEMO.volunteers.length);
  });

  it('keeps the list to the same length, without the same shelter and item twice', async () => {
    const { snap, forecasts, now } = await night();
    const ranked = suggestRuns({ bundles: snap.bundles, points: snap.points, shelters: snap.shelters, needs: snap.needs, now, forecasts, limit: 3 });
    const list = withPlannedRun(`vol-${DEMO.volunteers[0]}`, snap, now, forecasts, ranked);
    expect(list.length).toBe(ranked.length);
    expect(new Set(list.map((o) => `${o.shelterId}#${o.item}`)).size).toBe(list.length);
  });

  it('a planned run goes through the same claim as any other', async () => {
    const { ledger, snap, forecasts, now } = await night();
    const top = withPlannedRun(`vol-${DEMO.volunteers[2]}`, snap, now, forecasts, [])[0]!;
    const r = await ledger.claim({ bundleId: top.bundleId, shelterId: top.shelterId, volunteerId: `vol-${DEMO.volunteers[2]}`, requestId: randomUUID() });
    expect(r).toBeDefined();
    const after = await ledger.snapshot();
    expect(after.bundles.find((b) => b.id === top.bundleId)?.state).toBe('RESERVED');
  });

  it('offers nothing extra to a volunteer who has said they are done for tonight', async () => {
    const { snap, forecasts, now } = await night();
    const away = { ...snap, volunteers: snap.volunteers.map((v) => (v.id === `vol-${DEMO.volunteers[0]}` ? { ...v, available: false } : v)) };
    expect(withPlannedRun(`vol-${DEMO.volunteers[0]}`, away, now, forecasts, [])).toEqual([]);
  });
});
