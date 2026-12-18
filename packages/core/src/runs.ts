/**
 * Who is carrying what right now, and how long deliveries take.
 * Worked out from bundle state alone, so the numbers always match the ledger strip.
 */
import type { Bundle, BundleState, Item, Snapshot } from './types.js';

export interface ActiveRun {
  bundleId: string;
  item: Item;
  qty: number;
  state: Extract<BundleState, 'RESERVED' | 'IN_TRANSIT' | 'HANDED_OVER'>;
  volunteerId?: string;
  volunteerName: string;
  shelterId?: string;
  shelterName: string;
  /** When the bundle entered its current state. */
  since?: string;
  /** Set for runs on the road past their expected time. */
  overdue: boolean;
}

export interface DeliveryTimes {
  /** Bundles the shelter has confirmed. Only these count. */
  verified: number;
  /** Minutes from pickup at the desk to the shelter's confirmation, averaged. */
  avgRideMin?: number;
  /** Minutes from the claim to the shelter's confirmation, averaged. */
  avgClaimToVerifiedMin?: number;
  /** The slowest confirmed delivery, pickup to confirmation, in minutes. */
  slowestRideMin?: number;
}

const ORDER: Record<ActiveRun['state'], number> = { IN_TRANSIT: 0, HANDED_OVER: 1, RESERVED: 2 };

export function activeRuns(snap: Snapshot, now: string): ActiveRun[] {
  const t = Date.parse(now);
  const vName = new Map(snap.volunteers.map((v) => [v.id, v.name]));
  const sName = new Map(snap.shelters.map((s) => [s.id, s.name]));
  const runs: ActiveRun[] = [];
  for (const b of snap.bundles) {
    if (b.state !== 'RESERVED' && b.state !== 'IN_TRANSIT' && b.state !== 'HANDED_OVER') continue;
    runs.push({
      bundleId: b.id,
      item: b.item,
      qty: b.qty,
      state: b.state,
      volunteerId: b.holderId,
      volunteerName: (b.holderId && vName.get(b.holderId)) || (b.state === 'HANDED_OVER' ? 'Handed over' : 'Unknown'),
      shelterId: b.shelterId,
      shelterName: (b.shelterId && sName.get(b.shelterId)) || '',
      since: b.state === 'RESERVED' ? b.reservedAt : b.state === 'IN_TRANSIT' ? b.pickedUpAt : b.handedOverAt,
      overdue: b.state === 'IN_TRANSIT' && !!b.expectedBy && Date.parse(b.expectedBy) < t,
    });
  }
  return runs.sort((a, b) => Number(b.overdue) - Number(a.overdue) || ORDER[a.state] - ORDER[b.state] || (a.since ?? '').localeCompare(b.since ?? ''));
}

const minutes = (from?: string, to?: string) => (from && to ? (Date.parse(to) - Date.parse(from)) / 60_000 : undefined);
const mean = (xs: number[]) => (xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : undefined);

export function deliveryTimes(bundles: Bundle[]): DeliveryTimes {
  const done = bundles.filter((b) => b.state === 'VERIFIED' && b.verifiedAt);
  const rides = done.map((b) => minutes(b.pickedUpAt, b.verifiedAt)).filter((m): m is number => m !== undefined && m >= 0);
  const claims = done.map((b) => minutes(b.reservedAt, b.verifiedAt)).filter((m): m is number => m !== undefined && m >= 0);
  return {
    verified: done.length,
    avgRideMin: mean(rides),
    avgClaimToVerifiedMin: mean(claims),
    slowestRideMin: rides.length ? Math.round(Math.max(...rides)) : undefined,
  };
}
