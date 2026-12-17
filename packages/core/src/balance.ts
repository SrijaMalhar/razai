import type { BundleState, Item, Snapshot } from './types.js';
import { ITEMS } from './types.js';

export interface ItemBalance {
  item: Item;
  /** From intake records only. */
  donated: number;
  /** From current bundle states. */
  available: number;
  reserved: number;
  inTransit: number;
  handedOver: number;
  verified: number;
  ok: boolean;
}

export interface BalanceReport {
  ok: boolean;
  items: ItemBalance[];
  totals: Omit<ItemBalance, 'item' | 'ok'>;
  violations: string[];
}

const BUCKET: Record<BundleState, keyof Omit<ItemBalance, 'item' | 'ok' | 'donated'>> = {
  AVAILABLE: 'available',
  RESERVED: 'reserved',
  IN_TRANSIT: 'inTransit',
  HANDED_OVER: 'handedOver',
  VERIFIED: 'verified',
};

/**
 * The rules the coordinator screen shows live. Two independent sources must agree:
 * what intake logged, and where every bundle is right now. Plus every shelter's need
 * must match the bundles pointed at it, and no volunteer can hold two runs.
 */
export function checkBalance(snap: Snapshot): BalanceReport {
  const violations: string[] = [];
  const items: ItemBalance[] = ITEMS.map((item) => ({
    item,
    donated: snap.totals.donated[item] ?? 0,
    available: 0,
    reserved: 0,
    inTransit: 0,
    handedOver: 0,
    verified: 0,
    ok: true,
  }));
  const byItem = new Map(items.map((i) => [i.item, i]));

  for (const b of snap.bundles) {
    const row = byItem.get(b.item);
    if (!row) continue;
    row[BUCKET[b.state]] += b.qty;
    if (b.qty < 0) violations.push(`Bundle ${b.id} has a negative quantity`);
    if (b.state !== 'AVAILABLE' && b.state !== 'VERIFIED' && !b.holderId && b.state !== 'HANDED_OVER') {
      violations.push(`Bundle ${b.id} is ${b.state} with no volunteer`);
    }
  }
  for (const row of items) {
    const sum = row.available + row.reserved + row.inTransit + row.handedOver + row.verified;
    row.ok = sum === row.donated;
    if (!row.ok) violations.push(`${row.item}: donated ${row.donated} but bundles add up to ${sum}`);
  }

  // Each need must agree with the bundles pointed at that shelter.
  for (const n of snap.needs) {
    const toward = snap.bundles.filter((b) => b.shelterId === n.shelterId && b.item === n.item);
    const pledged = toward.filter((b) => b.state === 'RESERVED' || b.state === 'IN_TRANSIT' || b.state === 'HANDED_OVER').reduce((s, b) => s + b.qty, 0);
    const received = toward.filter((b) => b.state === 'VERIFIED').reduce((s, b) => s + b.qty, 0);
    if (n.pledged !== pledged) violations.push(`${n.shelterId} ${n.item}: need says ${n.pledged} pledged, bundles say ${pledged}`);
    if (n.received !== received) violations.push(`${n.shelterId} ${n.item}: need says ${n.received} received, bundles say ${received}`);
    if (n.remaining !== n.requested - n.pledged - n.received) violations.push(`${n.shelterId} ${n.item}: remaining is out of step`);
    if (n.pledged < 0 || n.received < 0) violations.push(`${n.shelterId} ${n.item}: negative count`);
  }

  // One active run per volunteer, and it must point back at them.
  const held = new Map<string, number>();
  for (const b of snap.bundles) {
    if ((b.state === 'RESERVED' || b.state === 'IN_TRANSIT') && b.holderId) held.set(b.holderId, (held.get(b.holderId) ?? 0) + 1);
  }
  for (const [v, count] of held) if (count > 1) violations.push(`Volunteer ${v} holds ${count} runs`);
  for (const v of snap.volunteers) {
    if (!v.activeBundleId) continue;
    const b = snap.bundles.find((x) => x.id === v.activeBundleId);
    if (!b || b.holderId !== v.id || (b.state !== 'RESERVED' && b.state !== 'IN_TRANSIT')) {
      violations.push(`Volunteer ${v.id} points at ${v.activeBundleId}, which is not their active run`);
    }
  }

  const totals = items.reduce(
    (t, r) => ({
      donated: t.donated + r.donated,
      available: t.available + r.available,
      reserved: t.reserved + r.reserved,
      inTransit: t.inTransit + r.inTransit,
      handedOver: t.handedOver + r.handedOver,
      verified: t.verified + r.verified,
    }),
    { donated: 0, available: 0, reserved: 0, inTransit: 0, handedOver: 0, verified: 0 },
  );
  return { ok: violations.length === 0, items, totals, violations };
}
