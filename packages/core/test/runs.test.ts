import { describe, expect, it } from 'vitest';
import { activeRuns, deliveryTimes } from '../src/runs.js';
import type { Bundle, Snapshot } from '../src/types.js';

const now = '2026-12-18T22:00:00+05:30';
const at = (min: number) => new Date(Date.parse(now) + min * 60_000).toISOString();
const bundle = (over: Partial<Bundle>): Bundle => ({
  id: 'B1', driveId: 'd', pointId: 'P1', item: 'BLANKET', qty: 5, state: 'AVAILABLE',
  createdAt: at(-120), version: 1, seeded: true, ...over,
});
const snap = (bundles: Bundle[]): Snapshot => ({
  driveId: 'd',
  shelters: [{ id: 'S1', driveId: 'd', name: 'Kashmere Gate shelter', area: 'N', lat: 0, lng: 0, capacity: 80, occupancy: 70, hasChildren: true, hasElderly: true, seeded: true }],
  needs: [],
  points: [],
  volunteers: [{ id: 'V1', driveId: 'd', name: 'Ravi', seeded: true }],
  bundles,
  suggestions: [],
  totals: { driveId: 'd', donated: {} },
  takenAt: now,
});

describe('who is carrying what', () => {
  it('lists only runs in progress, overdue first, with names', () => {
    const runs = activeRuns(
      snap([
        bundle({ id: 'B1' }),
        bundle({ id: 'B2', state: 'RESERVED', holderId: 'V1', shelterId: 'S1', reservedAt: at(-5) }),
        bundle({ id: 'B3', state: 'IN_TRANSIT', holderId: 'V1', shelterId: 'S1', pickedUpAt: at(-60), expectedBy: at(-10) }),
        bundle({ id: 'B4', state: 'VERIFIED', shelterId: 'S1', verifiedAt: at(-1) }),
      ]),
      now,
    );
    expect(runs.map((r) => r.bundleId)).toEqual(['B3', 'B2']);
    expect(runs[0]).toMatchObject({ overdue: true, volunteerName: 'Ravi', shelterName: 'Kashmere Gate shelter', since: at(-60) });
    expect(runs[1]?.overdue).toBe(false);
  });
});

describe('delivery times', () => {
  it('averages only deliveries the shelter confirmed', () => {
    const t = deliveryTimes([
      bundle({ id: 'B1', state: 'VERIFIED', reservedAt: at(-50), pickedUpAt: at(-40), verifiedAt: at(-20) }),
      bundle({ id: 'B2', state: 'VERIFIED', reservedAt: at(-30), pickedUpAt: at(-30), verifiedAt: at(0) }),
      bundle({ id: 'B3', state: 'HANDED_OVER', pickedUpAt: at(-90), handedOverAt: at(-1) }),
    ]);
    expect(t).toEqual({ verified: 2, avgRideMin: 25, avgClaimToVerifiedMin: 30, slowestRideMin: 30 });
  });

  it('says nothing rather than zero when no delivery is confirmed yet', () => {
    expect(deliveryTimes([bundle({})])).toEqual({ verified: 0, avgRideMin: undefined, avgClaimToVerifiedMin: undefined, slowestRideMin: undefined });
  });
});
