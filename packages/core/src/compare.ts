/**
 * "Why not a WhatsApp group?" A side-by-side replay on the current drive's numbers.
 * The same volunteers carry the same bundles to the same shelters' needs, two ways:
 *  - group chat: each volunteer goes to the nearer of the last two requests for their item they saw
 *    in the chat. Nobody knows who else is going, and requests are not marked done.
 *  - Razai: each volunteer takes the best run still open; a run is reserved the moment it is claimed.
 * This is a model of the group-chat behaviour, not a measurement, and the app labels it that way.
 */
import { roadKm } from './geo.js';
import { rankNeeds, type Forecast } from './priority.js';
import type { Bundle, Item, Snapshot } from './types.js';

export interface ModeResult {
  /** Share of requested items that arrived (capped at what each shelter asked for). */
  metPct: number;
  /** Items that arrived beyond what a shelter asked for. */
  overDelivered: number;
  /** Shelter needs that got nothing at all. */
  missed: number;
  /** Trips where the whole bundle was beyond what the shelter needed. */
  wastedTrips: number;
  /** Trips actually made. In Razai a bundle with no open need stays at the desk. */
  tripsMade: number;
  perNeed: { shelterId: string; item: Item; needed: number; delivered: number }[];
  /** Road km ridden over all trips, and the part of it spent on trips whose whole load wasn't needed. */
  kmRidden: number;
  kmWasted: number;
  /** Trip by trip, in the order the volunteers set out, so the screen can replay the night. */
  steps: ReplayStep[];
}

export interface ReplayStep {
  bundleId: string;
  item: Item;
  qty: number;
  /** Missing when the bundle stayed at the desk (Razai found no open need it fits). */
  shelterId?: string;
  km: number;
  wasted: boolean;
}

export interface Comparison {
  trips: number;
  chat: ModeResult;
  razai: ModeResult;
}

type NeedKey = `${string}#${Item}`;

function score(needs: Map<NeedKey, { shelterId: string; item: Item; needed: number }>, delivered: Map<NeedKey, number>): ModeResult {
  let asked = 0;
  let met = 0;
  let over = 0;
  let missed = 0;
  const perNeed: ModeResult['perNeed'] = [];
  for (const [k, n] of needs) {
    const d = delivered.get(k) ?? 0;
    asked += n.needed;
    met += Math.min(d, n.needed);
    over += Math.max(0, d - n.needed);
    if (n.needed > 0 && d === 0) missed++;
    perNeed.push({ shelterId: n.shelterId, item: n.item, needed: n.needed, delivered: d });
  }
  return { metPct: asked ? Math.round((met / asked) * 100) : 100, overDelivered: over, missed, wastedTrips: 0, tripsMade: 0, perNeed, kmRidden: 0, kmWasted: 0, steps: [] };
}

export function compareCoordination(snap: Snapshot, opts: { trips?: number; now: string; forecasts: Record<string, Forecast | undefined> }): Comparison {
  // What each shelter still needs tonight, before any of these trips.
  const needs = new Map<NeedKey, { shelterId: string; item: Item; needed: number }>();
  for (const n of snap.needs) {
    const needed = n.requested - n.received;
    if (needed > 0) needs.set(`${n.shelterId}#${n.item}`, { shelterId: n.shelterId, item: n.item, needed });
  }
  const pointById = new Map(snap.points.map((p) => [p.id, p]));
  const shelterById = new Map(snap.shelters.map((s) => [s.id, s]));
  const wanted = new Set([...needs.values()].map((n) => n.item));

  // The volunteers: one available bundle each, taken round-robin across collection points.
  const pool = snap.bundles.filter((b) => b.state === 'AVAILABLE' && wanted.has(b.item));
  const byPoint = new Map<string, Bundle[]>();
  for (const b of pool) byPoint.set(b.pointId, [...(byPoint.get(b.pointId) ?? []), b]);
  const trips: Bundle[] = [];
  const limit = opts.trips ?? Math.min(pool.length, 24);
  while (trips.length < limit && [...byPoint.values()].some((l) => l.length)) {
    for (const list of byPoint.values()) if (list.length && trips.length < limit) trips.push(list.shift()!);
  }

  const km = (b: Bundle, shelterId: string) => {
    const p = pointById.get(b.pointId);
    const s = shelterById.get(shelterId);
    return p && s ? roadKm(p, s) : 99;
  };

  // ---- group chat: requests in the order they were posted; each volunteer sees the last two for their item
  const posted = [...needs.values()].sort((a, b) => {
    const at = (x: typeof a) => snap.needs.find((n) => n.shelterId === x.shelterId && n.item === x.item)?.confirmedAt ?? '';
    return at(a).localeCompare(at(b)) || a.shelterId.localeCompare(b.shelterId);
  });
  const chatDelivered = new Map<NeedKey, number>();
  const chatSteps: ReplayStep[] = [];
  let chatWasted = 0;
  let chatTrips = 0;
  for (const b of trips) {
    const seen = posted.filter((n) => n.item === b.item).slice(-2);
    if (!seen.length) continue;
    const go = seen.reduce((best, n) => (km(b, n.shelterId) < km(b, best.shelterId) ? n : best));
    const k: NeedKey = `${go.shelterId}#${go.item}`;
    const before = chatDelivered.get(k) ?? 0;
    const wasted = before >= go.needed;
    if (wasted) chatWasted++;
    chatDelivered.set(k, before + b.qty);
    chatTrips++;
    chatSteps.push({ bundleId: b.id, item: b.item, qty: b.qty, shelterId: go.shelterId, km: km(b, go.shelterId), wasted });
  }

  // ---- Razai: best open run by priority, reserved on claim (never more than a shelter still needs)
  const ranked = rankNeeds({ shelters: snap.shelters, needs: snap.needs, points: snap.points, now: opts.now, forecasts: opts.forecasts });
  const order = new Map(ranked.map((r, i) => [`${r.shelterId}#${r.item}`, i]));
  const razaiDelivered = new Map<NeedKey, number>();
  const razaiSteps: ReplayStep[] = [];
  let razaiTrips = 0;
  for (const b of trips) {
    const open = [...needs.entries()]
      .filter(([k, n]) => n.item === b.item && n.needed - (razaiDelivered.get(k) ?? 0) >= b.qty)
      .sort(([a], [c]) => (order.get(a) ?? 99) - (order.get(c) ?? 99));
    const pick = open[0];
    if (!pick) {
      // No open need fits: the bundle stays at the desk for tomorrow.
      razaiSteps.push({ bundleId: b.id, item: b.item, qty: b.qty, km: 0, wasted: false });
      continue;
    }
    razaiDelivered.set(pick[0], (razaiDelivered.get(pick[0]) ?? 0) + b.qty);
    razaiTrips++;
    razaiSteps.push({ bundleId: b.id, item: b.item, qty: b.qty, shelterId: pick[1].shelterId, km: km(b, pick[1].shelterId), wasted: false });
  }

  const totalKm = (xs: ReplayStep[], onlyWasted = false) => Math.round(xs.filter((x) => !onlyWasted || x.wasted).reduce((t, x) => t + x.km, 0) * 10) / 10;
  const chat = { ...score(needs, chatDelivered), wastedTrips: chatWasted, tripsMade: chatTrips, steps: chatSteps, kmRidden: totalKm(chatSteps), kmWasted: totalKm(chatSteps, true) };
  const razai = { ...score(needs, razaiDelivered), tripsMade: razaiTrips, steps: razaiSteps, kmRidden: totalKm(razaiSteps), kmWasted: 0 };
  return { trips: trips.length, chat, razai };
}
