import { describe, expect, it } from 'vitest';
import { scoreNeed, suggestRuns, freshnessFactor, needStatus, type Forecast } from '../src/priority.js';
import { detectEscalations } from '../src/escalations.js';
import type { Bundle, Need, Shelter, Snapshot } from '../src/types.js';

const now = '2026-12-18T22:00:00+05:30';
const shelter = (over: Partial<Shelter> = {}): Shelter => ({
  id: 'S1', driveId: 'd', name: 'Sarai Kale Khan', area: 'SE', lat: 28.589, lng: 77.256,
  capacity: 80, occupancy: 40, hasChildren: false, hasElderly: false, seeded: true, ...over,
});
const need = (over: Partial<Need> = {}): Need => ({
  shelterId: 'S1', item: 'BLANKET', requested: 30, pledged: 0, received: 0, remaining: 30,
  confirmedAt: now, updatedAt: now, version: 1, ...over,
});
const cold = (minTempC: number): Forecast => ({ minTempC, coldestHour: 2, source: 'seeded', fetchedAt: now });

describe('priority score', () => {
  it('is deterministic and explains itself', () => {
    const a = scoreNeed({ shelter: shelter(), need: need(), now, forecast: cold(4), distanceKm: 3 });
    const b = scoreNeed({ shelter: shelter(), need: need(), now, forecast: cold(4), distanceKm: 3 });
    expect(a).toEqual(b);
    expect(a.reasons[0]).toBe('Needs 30 more blankets');
    expect(a.reasons).toContain('Drops to 4°C by 2 AM');
    expect(a.parts.reduce((s, p) => s + p.points, 0)).toBeCloseTo(a.score, 0);
  });

  it('ranks a colder night higher', () => {
    const mild = scoreNeed({ shelter: shelter(), need: need(), now, forecast: cold(11) });
    const bitter = scoreNeed({ shelter: shelter(), need: need(), now, forecast: cold(3) });
    expect(bitter.score).toBeGreaterThan(mild.score);
  });

  it('ranks children and elderly higher, all else equal', () => {
    const plain = scoreNeed({ shelter: shelter(), need: need(), now, forecast: cold(6) });
    const vulnerable = scoreNeed({ shelter: shelter({ hasChildren: true, hasElderly: true }), need: need(), now, forecast: cold(6) });
    expect(vulnerable.score - plain.score).toBe(15);
  });

  it('down-weights a need nobody has confirmed for hours and asks for reconfirmation', () => {
    const fresh = scoreNeed({ shelter: shelter(), need: need(), now, forecast: cold(5) });
    const old = scoreNeed({ shelter: shelter(), need: need({ confirmedAt: '2026-12-18T16:00:00+05:30' }), now, forecast: cold(5) });
    expect(old.score).toBeLessThan(fresh.score);
    expect(old.status).toBe('NEEDS_RECONFIRMATION');
    expect(old.reasons.at(-1)).toMatch(/confirmed 6 h ago, so counted at 50%/);
    expect(freshnessFactor(0)).toBe(1);
    expect(freshnessFactor(4)).toBeCloseTo(0.75);
  });

  it('says so when the forecast is unavailable instead of guessing', () => {
    const p = scoreNeed({ shelter: shelter(), need: need(), now });
    expect(p.reasons).toContain('Forecast unavailable, cold not counted');
    expect(p.parts.find((x) => x.key === 'cold')?.points).toBe(0);
  });

  it('scores a fully met need as zero', () => {
    expect(scoreNeed({ shelter: shelter(), need: need({ remaining: 0, received: 30 }), now, forecast: cold(2) }).score).toBe(0);
    expect(needStatus(need({ remaining: 0, received: 30 }), now)).toBe('FULFILLED');
  });
});

describe('run suggestions', () => {
  it('only offers runs the shelter can take whole, best first', () => {
    const b = (id: string, qty: number): Bundle => ({ id, driveId: 'd', pointId: 'P', item: 'BLANKET', qty, state: 'AVAILABLE', createdAt: now, version: 1, seeded: true });
    const runs = suggestRuns({
      bundles: [b('B1', 10), b('B2', 40)],
      points: [{ id: 'P', driveId: 'd', name: 'Hostel', lat: 28.567, lng: 77.21, seeded: true }],
      shelters: [shelter(), shelter({ id: 'S2', name: 'Nizamuddin', lat: 28.591, lng: 77.245, hasChildren: true })],
      needs: [need(), need({ shelterId: 'S2', requested: 12, remaining: 12 })],
      now,
      forecasts: { S1: cold(5), S2: cold(5) },
    });
    expect(runs.every((r) => r.bundleId === 'B1')).toBe(true);
    expect(runs.map((r) => r.shelterId)).toHaveLength(2);
  });
});

describe('escalations', () => {
  it('asks the coordinator to check on a volunteer whose run is overdue', () => {
    const snap: Snapshot = {
      driveId: 'd', shelters: [shelter()], needs: [need({ pledged: 10, remaining: 20 })], points: [],
      volunteers: [{ id: 'V1', driveId: 'd', name: 'Ravi', activeBundleId: 'B1', seeded: true }],
      bundles: [{ id: 'B1', driveId: 'd', pointId: 'P', item: 'BLANKET', qty: 10, state: 'IN_TRANSIT', holderId: 'V1', shelterId: 'S1', expectedBy: '2026-12-18T21:30:00+05:30', createdAt: now, version: 3, seeded: true }],
      suggestions: [], totals: { driveId: 'd', donated: { BLANKET: 10 } }, takenAt: now,
    };
    const list = detectEscalations(snap, now, {});
    expect(list[0]).toMatchObject({ kind: 'RUN_OVERDUE', title: 'Check on Ravi', severity: 'high' });
  });
});
