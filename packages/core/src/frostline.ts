/**
 * Frostline: plan the whole night against the cold.
 *
 * The volunteer screen ranks runs one phone at a time. Frostline looks at every bundle still at a desk and every
 * shelter still short at once, and asks a different question: how much of tonight's cold does each blanket cover
 * by the time it arrives?
 *
 *   cold ahead      degree-hours below 10°C left in the night at a shelter from a given moment, read off the
 *                   hourly forecast (the same 10°C where the priority score's cold part starts)
 *   value of a run  items × the shelter's weight × cold ahead when the run arrives
 *   shelter weight  1, plus 0.3 with children and 0.2 with elderly residents, times the need's freshness
 *
 * The plan is worked out per item as a transportation problem and solved with min-cost flow. The flow's value
 * is an upper bound no plan of whole bundles can beat; the plan rounds it to whole bundles and improves it with
 * moves and swaps. When the plan reaches the bound it is proven best (always the case when every bundle of an
 * item is the same size, as when a desk logs "20 bags of 10"); otherwise the gap to the bound is reported.
 *
 * The same night is then played three ways with the same riders and the same bundles: a group chat, run-by-run
 * ranking, and Frostline. Everything here is a plan and a model. Nothing is claimed or moved; the claim stays
 * the one transaction it always was.
 */
import { compareCoordination } from './compare.js';
import { roadKm, roadMinutes } from './geo.js';
import { freshnessFactor, hoursBetween, type Forecast } from './priority.js';
import { seededCurve } from './forecast.js';
import type { Bundle, CollectionPoint, Item, Need, Shelter, Snapshot } from './types.js';

/** Below this, a night counts as cold. Matches where the priority score's cold part starts. */
export const COMFORT_C = 10;
/** Minutes at a desk to find the bundle and scan its label, and at the gate to hand it over. */
export const HANDLING_MINUTES = 5;
const HOUR = 3_600_000;
const EPS = 1e-9;

export type Strategy = 'chat' | 'ranked' | 'frostline';

export interface PlannedTrip {
  bundleId: string;
  pointId: string;
  shelterId: string;
  item: Item;
  qty: number;
  km: number;
  departAt: string;
  arriveAt: string;
  /** Arrives before the coldest hour of that shelter's night. */
  beforeColdest: boolean;
  /** Degree-hours below 10°C still ahead at the shelter when this run arrives. */
  coldAhead: number;
}

export interface ShelterCold {
  shelterId: string;
  coldestAt?: string;
  coldestC?: number;
  /** Degree-hours below 10°C left in the night right now. */
  coldAheadNow: number;
  weight: number;
  source: 'open-meteo' | 'seeded' | 'assumed';
}

export interface Outcome {
  strategy: Strategy;
  /** Share of tonight's cold at stake that the delivered items cover, 0 to 100. */
  coveredPct: number;
  /** Items that arrive before their shelter's coldest hour (within what each shelter asked for). */
  beforeColdest: number;
  /** Items that arrive at all, within what each shelter asked for. */
  delivered: number;
  /** Trips that carried a bundle nobody needed any more. */
  wastedTrips: number;
  tripsMade: number;
  /** When the last useful run arrives. */
  lastArrival?: string;
}

export interface FrostlinePlan {
  now: string;
  riders: number;
  trips: PlannedTrip[];
  shelters: ShelterCold[];
  /** Plan value and the min-cost flow bound, in weighted item degree-hours, assuming every run could leave now. */
  value: number;
  bound: number;
  gapPct: number;
  proven: boolean;
  /** The same night, the same riders, three ways. */
  outcomes: Record<Strategy, Outcome>;
  /** Bundles with no open need they fit. They wait at the desk. */
  waiting: string[];
}

// ------------------------------------------------------------------ cold curve

type Hour = { start: number; tempC: number };

function curveFor(forecast: Forecast | undefined, now: Date): { hours: Hour[]; source: ShelterCold['source'] } {
  const raw = forecast?.hours?.length ? forecast.hours : seededCurve(forecast?.minTempC ?? 8, now);
  const hours = raw
    .map((h) => ({ start: Date.parse(`${h.at}:00:00+05:30`), tempC: h.tempC }))
    .filter((h) => Number.isFinite(h.start) && Number.isFinite(h.tempC))
    .sort((a, b) => a.start - b.start);
  return { hours, source: forecast?.hours?.length ? forecast.source : forecast ? 'seeded' : 'assumed' };
}

/** Degree-hours below COMFORT_C in the curve from `at` on, counting a partly gone hour by the part left. */
export function coldAhead(hours: Hour[], at: number): number {
  let total = 0;
  for (const h of hours) {
    const end = h.start + HOUR;
    if (end <= at) continue;
    const part = (end - Math.max(at, h.start)) / HOUR;
    total += Math.max(0, COMFORT_C - h.tempC) * part;
  }
  return total;
}

function coldestOf(hours: Hour[], from: number): Hour | undefined {
  let best: Hour | undefined;
  for (const h of hours) if (h.start + HOUR > from && (!best || h.tempC < best.tempC)) best = h;
  return best;
}

export function shelterWeight(shelter: Shelter, need: Need | undefined, nowIso: string): number {
  const base = 1 + (shelter.hasChildren ? 0.3 : 0) + (shelter.hasElderly ? 0.2 : 0);
  return need ? base * freshnessFactor(hoursBetween(need.confirmedAt, nowIso)) : base;
}

// ------------------------------------------------------------------ min-cost flow

interface Edge {
  to: number;
  cap: number;
  cost: number;
  rev: number;
}

/**
 * Successive shortest paths with Bellman-Ford, stopping as soon as no path makes money. Costs are negative
 * profits, so the result is the most profitable flow. Graphs here are small (desks × shelters for one item).
 */
export class MinCostFlow {
  readonly g: Edge[][];
  constructor(n: number) {
    this.g = Array.from({ length: n }, () => []);
  }
  add(from: number, to: number, cap: number, cost: number): Edge {
    const e: Edge = { to, cap, cost, rev: this.g[to]!.length };
    this.g[from]!.push(e);
    this.g[to]!.push({ to: from, cap: 0, cost: -cost, rev: this.g[from]!.length - 1 });
    return e;
  }
  /** Returns the total cost of the flow it sent (negative when it made a profit). */
  run(s: number, t: number): number {
    const n = this.g.length;
    let total = 0;
    for (;;) {
      const dist = new Array<number>(n).fill(Infinity);
      const prev = new Array<[number, number] | undefined>(n).fill(undefined);
      dist[s] = 0;
      for (let round = 0; round < n; round++) {
        let changed = false;
        for (let u = 0; u < n; u++) {
          if (dist[u] === Infinity) continue;
          this.g[u]!.forEach((e, i) => {
            if (e.cap > 0 && dist[u]! + e.cost < dist[e.to]! - EPS) {
              dist[e.to] = dist[u]! + e.cost;
              prev[e.to] = [u, i];
              changed = true;
            }
          });
        }
        if (!changed) break;
      }
      if (dist[t] === Infinity || dist[t]! >= -EPS) return total;
      let push = Infinity;
      for (let v = t; v !== s; ) {
        const [u, i] = prev[v]!;
        push = Math.min(push, this.g[u]![i]!.cap);
        v = u;
      }
      for (let v = t; v !== s; ) {
        const [u, i] = prev[v]!;
        const e = this.g[u]![i]!;
        e.cap -= push;
        this.g[v]![e.rev]!.cap += push;
        v = u;
      }
      total += push * dist[t]!;
    }
  }
}

// ------------------------------------------------------------------ planning one item

interface Klass {
  pointId: string;
  qty: number;
  bundleIds: string[];
}

interface Slot {
  key: string;
  shelterId: string;
  remaining: number;
}

/**
 * Best whole-bundle assignment for one item. `perItem(c, n)` is the value of one item from class c delivered to
 * slot n (0 or less: never worth it). Returns bundle -> slot, the plan's value and the flow bound.
 */
export function assignItem(classes: Klass[], slots: Slot[], perItem: (c: number, n: number) => number) {
  const C = classes.length;
  const N = slots.length;
  const sizes = new Set(classes.map((k) => k.qty));
  const single = sizes.size === 1 ? [...sizes][0]! : undefined;
  const S = C + N;
  const T = S + 1;
  const f = new MinCostFlow(T + 1);
  const mid: (Edge | undefined)[][] = classes.map(() => new Array<Edge | undefined>(N).fill(undefined));
  classes.forEach((k, c) => f.add(S, c, k.qty * k.bundleIds.length, 0));
  for (let c = 0; c < C; c++) {
    for (let n = 0; n < N; n++) {
      const v = perItem(c, n);
      if (v > EPS && classes[c]!.qty <= slots[n]!.remaining) mid[c]![n] = f.add(c, C + n, Infinity, -v);
    }
  }
  slots.forEach((s, n) => {
    // With one bundle size, only whole bundles fit, so the bound is exactly the best plan.
    const cap = single ? Math.floor(s.remaining / single) * single : s.remaining;
    if (cap > 0) f.add(C + n, T, cap, 0);
  });
  const bound = -f.run(S, T);

  // Round down to whole bundles, then fill and improve.
  const free = classes.map((k) => [...k.bundleIds]);
  const room = slots.map((s) => s.remaining);
  const at = new Map<string, { c: number; n: number }>();
  const put = (c: number, n: number) => {
    const id = free[c]!.shift()!;
    room[n]! -= classes[c]!.qty;
    at.set(id, { c, n });
  };
  for (let c = 0; c < C; c++) {
    for (let n = 0; n < N; n++) {
      const e = mid[c]![n];
      if (!e) continue;
      const sent = f.g[C + n]![e.rev]!.cap;
      for (let k = Math.floor((sent + EPS) / classes[c]!.qty); k > 0 && free[c]!.length && room[n]! >= classes[c]!.qty; k--) put(c, n);
    }
  }
  const gain = (c: number, n: number) => perItem(c, n) * classes[c]!.qty;
  // Greedy fill with what is left.
  for (;;) {
    let best: { c: number; n: number; g: number } | undefined;
    for (let c = 0; c < C; c++) {
      if (!free[c]!.length) continue;
      for (let n = 0; n < N; n++) {
        if (room[n]! < classes[c]!.qty) continue;
        const g = gain(c, n);
        if (g > EPS && (!best || g > best.g + EPS)) best = { c, n, g };
      }
    }
    if (!best) break;
    put(best.c, best.n);
  }
  // Moves and swaps until nothing improves.
  for (let guard = 0; guard < 10_000; guard++) {
    let improved = false;
    for (const [id, { c, n }] of at) {
      // Move this bundle to a better slot with room.
      for (let m = 0; m < N && !improved; m++) {
        if (m === n || room[m]! < classes[c]!.qty || gain(c, m) <= gain(c, n) + EPS) continue;
        room[n]! += classes[c]!.qty;
        room[m]! -= classes[c]!.qty;
        at.set(id, { c, n: m });
        improved = true;
      }
      if (improved) break;
      // Swap it for a waiting bundle of another class that is worth more in this slot.
      for (let d = 0; d < C && !improved; d++) {
        if (d === c || !free[d]!.length) continue;
        if (room[n]! + classes[c]!.qty < classes[d]!.qty || gain(d, n) <= gain(c, n) + EPS) continue;
        const other = free[d]!.shift()!;
        free[c]!.push(id);
        at.delete(id);
        room[n]! += classes[c]!.qty - classes[d]!.qty;
        at.set(other, { c: d, n });
        improved = true;
      }
      if (improved) break;
    }
    if (!improved) break;
  }
  let value = 0;
  for (const { c, n } of at.values()) value += gain(c, n);
  if (single !== undefined || value >= bound - EPS) return { at, value, bound: Math.max(bound, value), waiting: free.flat() };

  // Mixed sizes and a gap to the bound: search every split of whole bundles, pruned by the best still possible.
  const exact = searchExact(classes, slots, gain, value);
  if (!exact) return { at, value, bound, waiting: free.flat() };
  if (exact.value > value + EPS) {
    const next = new Map<string, { c: number; n: number }>();
    const left = classes.map((k) => [...k.bundleIds]);
    exact.counts.forEach((row, c) => row.forEach((x, n) => {
      for (let i = 0; i < x; i++) next.set(left[c]!.shift()!, { c, n });
    }));
    return { at: next, value: exact.value, bound: exact.value, waiting: left.flat() };
  }
  return { at, value, bound: value, waiting: free.flat() };
}

/** How many search steps the exact search may take before it gives up and the gap to the bound is reported. */
export const EXACT_BUDGET = 400_000;

/**
 * Depth-first over how many bundles of each class go to each slot, best first, cut wherever even the best value
 * left for every remaining bundle can't beat the plan in hand. Returns undefined if it runs out of budget.
 */
function searchExact(classes: Klass[], slots: Slot[], gain: (c: number, n: number) => number, incumbent: number) {
  const C = classes.length;
  const N = slots.length;
  const room = slots.map((s) => s.remaining);
  const counts = classes.map(() => new Array<number>(N).fill(0));
  const bestPer = classes.map((_, c) => Math.max(0, ...slots.map((_, n) => gain(c, n))));
  // Upper bound for the classes from c on: each bundle at its best slot.
  const tail = new Array<number>(C + 1).fill(0);
  for (let c = C - 1; c >= 0; c--) tail[c] = tail[c + 1]! + bestPer[c]! * classes[c]!.bundleIds.length;
  let best = incumbent;
  let bestCounts: number[][] | undefined;
  let steps = 0;
  const order = classes.map((_, c) => slots.map((_, n) => n).sort((a, b) => gain(c, b) - gain(c, a)));
  const walk = (c: number, j: number, left: number, total: number): boolean => {
    if (++steps > EXACT_BUDGET) return false;
    if (c === C) {
      if (total > best + EPS) {
        best = total;
        bestCounts = counts.map((r) => [...r]);
      }
      return true;
    }
    if (total + left * bestPer[c]! + tail[c + 1]! <= best + EPS) return true;
    if (j === N || left === 0) return walk(c + 1, 0, c + 1 < C ? classes[c + 1]!.bundleIds.length : 0, total);
    const n = order[c]![j]!;
    const q = classes[c]!.qty;
    const g = gain(c, n);
    const most = g > EPS ? Math.min(left, Math.floor(room[n]! / q)) : 0;
    for (let x = most; x >= 0; x--) {
      room[n]! -= x * q;
      counts[c]![n] = x;
      const ok = walk(c, j + 1, left - x, total + x * g);
      room[n]! += x * q;
      counts[c]![n] = 0;
      if (!ok) return false;
    }
    return true;
  };
  if (!walk(0, 0, C ? classes[0]!.bundleIds.length : 0, 0)) return undefined;
  return { value: best, counts: bestCounts ?? [] };
}

// ------------------------------------------------------------------ riders

interface Run {
  bundle: Bundle;
  shelterId: string;
}

/** Riders leave as soon as one is free; each goes back to the same desk after a hand-over. */
function schedule(runs: Run[], riders: number, now: number, points: Map<string, CollectionPoint>, shelters: Map<string, Shelter>) {
  const free = new Array<number>(Math.max(1, riders)).fill(now);
  return runs.map((r) => {
    const p = points.get(r.bundle.pointId)!;
    const s = shelters.get(r.shelterId)!;
    const ride = roadMinutes(p, s) * 60_000;
    let i = 0;
    for (let j = 1; j < free.length; j++) if (free[j]! < free[i]!) i = j;
    const depart = free[i]!;
    const arrive = depart + HANDLING_MINUTES * 60_000 + ride;
    free[i] = arrive + HANDLING_MINUTES * 60_000 + ride;
    return { ...r, depart, arrive, km: roadKm(p, s) };
  });
}

// ------------------------------------------------------------------ the whole night

export function planNight(snap: Snapshot, opts: { now: string; forecasts: Record<string, Forecast | undefined>; riders?: number }): FrostlinePlan {
  const nowMs = Date.parse(opts.now);
  const nowDate = new Date(nowMs);
  const points = new Map(snap.points.map((p) => [p.id, p]));
  const shelters = new Map(snap.shelters.map((s) => [s.id, s]));
  const open = snap.needs.filter((n) => n.remaining > 0 && shelters.has(n.shelterId));
  const needKey = (shelterId: string, item: Item) => `${shelterId}#${item}`;
  const needBy = new Map(open.map((n) => [needKey(n.shelterId, n.item), n]));

  const curves = new Map<string, ReturnType<typeof curveFor>>();
  const cold: ShelterCold[] = snap.shelters.map((s) => {
    const curve = curveFor(opts.forecasts[s.id], nowDate);
    curves.set(s.id, curve);
    const c = coldestOf(curve.hours, nowMs);
    const firstNeed = open.find((n) => n.shelterId === s.id);
    return {
      shelterId: s.id,
      coldestAt: c ? new Date(c.start).toISOString() : undefined,
      coldestC: c?.tempC,
      coldAheadNow: Math.round(coldAhead(curve.hours, nowMs) * 10) / 10,
      weight: Math.round(shelterWeight(s, firstNeed, opts.now) * 100) / 100,
      source: curve.source,
    };
  });
  const coldestAt = new Map(cold.map((c) => [c.shelterId, c.coldestAt ? Date.parse(c.coldestAt) : Infinity]));
  const perItemAt = (shelterId: string, item: Item, at: number) => {
    const s = shelters.get(shelterId)!;
    return shelterWeight(s, needBy.get(needKey(shelterId, item)), opts.now) * coldAhead(curves.get(shelterId)!.hours, at);
  };

  const available = snap.bundles.filter((b) => b.state === 'AVAILABLE' && points.has(b.pointId)).sort((a, b) => a.id.localeCompare(b.id));
  const riders = opts.riders ?? Math.max(1, snap.volunteers.filter((v) => v.available !== false && !v.activeBundleId).length);

  // ---- assign, item by item
  let value = 0;
  let bound = 0;
  const runs: Run[] = [];
  const waiting: string[] = [];
  const items = [...new Set(available.map((b) => b.item))].sort();
  for (const item of items) {
    const mine = available.filter((b) => b.item === item);
    const slots: Slot[] = open.filter((n) => n.item === item).map((n) => ({ key: needKey(n.shelterId, item), shelterId: n.shelterId, remaining: n.remaining }));
    const byClass = new Map<string, Klass>();
    for (const b of mine) {
      const k = `${b.pointId}#${b.qty}`;
      const cls = byClass.get(k) ?? { pointId: b.pointId, qty: b.qty, bundleIds: [] };
      cls.bundleIds.push(b.id);
      byClass.set(k, cls);
    }
    const classes = [...byClass.values()];
    const arriveIfNow = (c: number, n: number) =>
      nowMs + (HANDLING_MINUTES + roadMinutes(points.get(classes[c]!.pointId)!, shelters.get(slots[n]!.shelterId)!)) * 60_000;
    const r = assignItem(classes, slots, (c, n) => perItemAt(slots[n]!.shelterId, item, arriveIfNow(c, n)));
    value += r.value;
    bound += r.bound;
    waiting.push(...r.waiting);
    const byId = new Map(mine.map((b) => [b.id, b]));
    for (const [id, { n }] of r.at) runs.push({ bundle: byId.get(id)!, shelterId: slots[n]!.shelterId });
  }

  // ---- the order runs leave in: most cold at stake first
  const stake = (r: Run) => {
    const p = points.get(r.bundle.pointId)!;
    const s = shelters.get(r.shelterId)!;
    return r.bundle.qty * perItemAt(r.shelterId, r.bundle.item, nowMs + (HANDLING_MINUTES + roadMinutes(p, s)) * 60_000);
  };
  runs.sort((a, b) => stake(b) - stake(a) || a.bundle.id.localeCompare(b.bundle.id));
  const timed = schedule(runs, riders, nowMs, points, shelters);
  const trips: PlannedTrip[] = timed.map((t) => ({
    bundleId: t.bundle.id,
    pointId: t.bundle.pointId,
    shelterId: t.shelterId,
    item: t.bundle.item,
    qty: t.bundle.qty,
    km: Math.round(t.km * 10) / 10,
    departAt: new Date(t.depart).toISOString(),
    arriveAt: new Date(t.arrive).toISOString(),
    beforeColdest: t.arrive < coldestAt.get(t.shelterId)!,
    coldAhead: Math.round(coldAhead(curves.get(t.shelterId)!.hours, t.arrive) * 10) / 10,
  }));

  // ---- the same night three ways, same riders, same bundles
  const stakeTotal = open.reduce((t, n) => t + n.remaining * perItemAt(n.shelterId, n.item, nowMs), 0);
  const play = (strategy: Strategy, list: Run[]): Outcome => {
    const room = new Map(open.map((n) => [needKey(n.shelterId, n.item), n.remaining]));
    let covered = 0;
    let before = 0;
    let delivered = 0;
    let wasted = 0;
    let last: number | undefined;
    const done = schedule(list, riders, nowMs, points, shelters).sort((a, b) => a.arrive - b.arrive);
    for (const t of done) {
      const k = needKey(t.shelterId, t.bundle.item);
      const left = room.get(k) ?? 0;
      const useful = Math.min(left, t.bundle.qty);
      if (useful <= 0) {
        wasted++;
        continue;
      }
      room.set(k, left - useful);
      covered += useful * perItemAt(t.shelterId, t.bundle.item, t.arrive);
      delivered += useful;
      if (t.arrive < coldestAt.get(t.shelterId)!) before += useful;
      last = Math.max(last ?? 0, t.arrive);
    }
    return {
      strategy,
      coveredPct: stakeTotal > 0 ? Math.round((covered / stakeTotal) * 1000) / 10 : 0,
      beforeColdest: before,
      delivered,
      wastedTrips: wasted,
      tripsMade: list.length,
      lastArrival: last === undefined ? undefined : new Date(last).toISOString(),
    };
  };
  const cmp = compareCoordination(snap, { now: opts.now, forecasts: opts.forecasts, trips: available.length });
  const byId = new Map(available.map((b) => [b.id, b]));
  const fromSteps = (steps: typeof cmp.chat.steps): Run[] =>
    steps.filter((s) => s.shelterId && byId.has(s.bundleId)).map((s) => ({ bundle: byId.get(s.bundleId)!, shelterId: s.shelterId! }));

  const gap = bound > EPS ? ((bound - value) / bound) * 100 : 0;
  return {
    now: opts.now,
    riders,
    trips,
    shelters: cold,
    value: Math.round(value * 10) / 10,
    bound: Math.round(bound * 10) / 10,
    gapPct: Math.round(gap * 100) / 100,
    proven: gap < 0.005,
    outcomes: {
      chat: play('chat', fromSteps(cmp.chat.steps)),
      ranked: play('ranked', fromSteps(cmp.razai.steps)),
      frostline: play('frostline', runs),
    },
    waiting: waiting.sort(),
  };
}

/** The run Frostline would give a volunteer next: the first planned trip still waiting to leave. */
export function nextPlannedFor(plan: FrostlinePlan, taken: Set<string> = new Set()): PlannedTrip | undefined {
  return plan.trips.find((t) => !taken.has(t.bundleId));
}

