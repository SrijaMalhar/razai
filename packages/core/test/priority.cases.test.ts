/**
 * Priority is a sum of named parts with fixed weights, so every part can be checked on its own,
 * and the total can be checked for the rules that make it explainable: bounded, ordered, and never
 * ranking a warmer, emptier, farther shelter above a colder, fuller, closer one.
 */
import { describe, expect, it } from 'vitest';
import { freshnessFactor, hoursBetween, needStatus, rankNeeds, scoreNeed, suggestRuns, WEIGHTS, type Forecast } from '../src/priority.js';
import { ITEMS, type Bundle, type CollectionPoint, type Item, type Need, type Shelter } from '../src/types.js';

const NOW = '2026-12-18T21:00:00.000Z';
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

const shelter = (over: Partial<Shelter> = {}): Shelter => ({
  id: 'S1', driveId: 'd', name: 'Shelter', area: 'A', lat: 28.59, lng: 77.25, capacity: 100, occupancy: 50,
  hasChildren: false, hasElderly: false, seeded: true, ...over,
});
const need = (over: Partial<Need> = {}): Need => ({
  shelterId: 'S1', item: 'BLANKET', requested: 30, pledged: 0, received: 0, remaining: 30,
  confirmedAt: NOW, updatedAt: NOW, version: 1, ...over,
});
const forecast = (minTempC: number, coldestHour?: number): Forecast => ({ minTempC, coldestHour, source: 'seeded', fetchedAt: NOW });
const part = (p: ReturnType<typeof scoreNeed>, key: keyof typeof WEIGHTS) => p.parts.find((x) => x.key === key)!.points;

describe('freshness', () => {
  const rows: [number, number][] = [
    [0, 1], [0.5, 1], [1, 1], [2, 1], [2.5, 0.9375], [3, 0.875], [3.5, 0.8125], [4, 0.75], [4.5, 0.6875],
    [5, 0.625], [5.5, 0.5625], [6, 0.5], [7, 0.5], [12, 0.5], [24, 0.5], [72, 0.5],
  ];
  it.each(rows)('a need confirmed %d h ago counts at %d', (h, f) => {
    expect(freshnessFactor(h)).toBeCloseTo(f, 10);
  });
  it.each([0, 1, 2, 3, 4, 5, 6, 8])('never rises as a need gets older (%i h to %i.5 h)', (h) => {
    expect(freshnessFactor(h + 0.5)).toBeLessThanOrEqual(freshnessFactor(h));
  });
});

describe('hoursBetween', () => {
  const rows: [string, number][] = [
    ['2026-12-18T21:00:00.000Z', 0], ['2026-12-18T20:00:00.000Z', 1], ['2026-12-18T20:30:00.000Z', 0.5],
    ['2026-12-18T15:00:00.000Z', 6], ['2026-12-17T21:00:00.000Z', 24], ['2026-12-18T22:00:00.000Z', 0], ['2026-12-19T21:00:00.000Z', 0],
  ];
  it.each(rows)('from %s to now is %d h', (from, h) => {
    expect(hoursBetween(from, NOW)).toBeCloseTo(h, 10);
  });
});

describe('need status', () => {
  const rows: [string, Partial<Need>, string][] = [
    ['fresh, nothing received', {}, 'VERIFIED'],
    ['fresh, some received', { received: 10 }, 'PARTIALLY_FULFILLED'],
    ['fresh, all received', { received: 30 }, 'FULFILLED'],
    ['fresh, more than asked received', { received: 40 }, 'FULFILLED'],
    ['old, all received', { received: 30, confirmedAt: hoursAgo(9) }, 'FULFILLED'],
    ['3 h old', { confirmedAt: hoursAgo(3) }, 'VERIFIED'],
    ['3 h 1 min old', { confirmedAt: hoursAgo(3 + 1 / 60) }, 'NEEDS_RECONFIRMATION'],
    ['5 h old, some received', { received: 5, confirmedAt: hoursAgo(5) }, 'NEEDS_RECONFIRMATION'],
    ['asked for nothing, received nothing', { requested: 0, remaining: 0 }, 'VERIFIED'],
    ['asked for nothing, old', { requested: 0, remaining: 0, confirmedAt: hoursAgo(8) }, 'NEEDS_RECONFIRMATION'],
    ['2 h old, some received', { received: 1, confirmedAt: hoursAgo(2) }, 'PARTIALLY_FULFILLED'],
  ];
  it.each(rows)('%s', (_name, over, status) => {
    expect(needStatus(need(over), NOW)).toBe(status);
  });
});

describe('the shortage part', () => {
  const rows: [number, number][] = [[0, 0], [1, 1.2], [3, 3.5], [6, 7], [10, 11.7], [15, 17.5], [20, 23.3], [24, 28], [29, 33.8], [30, 35], [31, 35], [60, 35], [-10, 0]];
  it.each(rows)('%i items missing scores %d of 35', (missing, points) => {
    expect(part(scoreNeed({ shelter: shelter(), need: need({ remaining: missing }), now: NOW }), 'shortage')).toBe(points);
  });
});

describe('the cold part', () => {
  const rows: [number, number][] = [
    [14, 0], [12, 0], [10.5, 0], [10, 0], [9, 3.1], [8, 6.3], [7, 9.4], [6, 12.5], [5, 15.6], [4, 18.8], [3, 21.9],
    [2.5, 23.4], [2, 25], [1, 25], [0, 25], [-3, 25],
  ];
  it.each(rows)('a low of %d°C scores %d of 25', (t, points) => {
    expect(part(scoreNeed({ shelter: shelter(), need: need(), now: NOW, forecast: forecast(t) }), 'cold')).toBe(points);
  });
  it('counts nothing for cold, and says so, without a forecast', () => {
    const p = scoreNeed({ shelter: shelter(), need: need(), now: NOW });
    expect(part(p, 'cold')).toBe(0);
    expect(p.reasons).toContain('Forecast unavailable, cold not counted');
  });
});

describe('the vulnerable part', () => {
  const rows: [boolean, boolean, number, string | undefined][] = [
    [false, false, 0, undefined], [true, false, 9, 'Has children'], [false, true, 6, 'Has elderly residents'], [true, true, 15, 'Has children and elderly residents'],
  ];
  it.each(rows)('children %s, elderly %s: %d points', (hasChildren, hasElderly, points, reason) => {
    const p = scoreNeed({ shelter: shelter({ hasChildren, hasElderly }), need: need(), now: NOW });
    expect(part(p, 'vulnerable')).toBe(points);
    if (reason) expect(p.reasons).toContain(reason);
    else expect(p.reasons.some((r) => r.startsWith('Has '))).toBe(false);
  });
});

describe('the crowding part', () => {
  const rows: [number, number, number, boolean][] = [
    [0, 100, 0, false], [25, 100, 2.5, false], [50, 100, 5, false], [89, 100, 8.9, false], [90, 100, 9, true], [99, 100, 9.9, true],
    [100, 100, 10, true], [120, 100, 10, true], [78, 80, 9.8, true], [40, 60, 6.7, false], [10, 0, 0, false], [0, 0, 0, false],
  ];
  it.each(rows)('%i staying of %i beds: %d points, nearly full %s', (occupancy, capacity, points, full) => {
    const p = scoreNeed({ shelter: shelter({ occupancy, capacity }), need: need(), now: NOW });
    expect(part(p, 'crowding')).toBe(points);
    expect(p.reasons.includes(`Nearly full: ${occupancy} of ${capacity}`)).toBe(full);
  });
});

describe('the distance part', () => {
  const rows: [number, number][] = [[0, 15], [1, 14], [3, 12], [5, 10], [7.5, 7.5], [10, 5], [12, 3], [14, 1], [15, 0], [20, 0], [40, 0]];
  it.each(rows)('a %d km ride scores %d of 15', (km, points) => {
    const p = scoreNeed({ shelter: shelter(), need: need(), now: NOW, distanceKm: km });
    expect(part(p, 'distance')).toBe(points);
    expect(p.reasons).toContain(`${km} km ride`);
  });
  it('counts nothing for distance when it isn\'t known', () => {
    const p = scoreNeed({ shelter: shelter(), need: need(), now: NOW });
    expect(part(p, 'distance')).toBe(0);
    expect(p.distanceKm).toBeUndefined();
  });
});

describe('when the cold peaks, in words', () => {
  const labels = ['12 AM', '1 AM', '2 AM', '3 AM', '4 AM', '5 AM', '6 AM', '7 AM', '8 AM', '9 AM', '10 AM', '11 AM',
    '12 PM', '1 PM', '2 PM', '3 PM', '4 PM', '5 PM', '6 PM', '7 PM', '8 PM', '9 PM', '10 PM', '11 PM'];
  it.each(labels.map((l, h) => [h, l] as const))('coldest at hour %i reads "by %s"', (h, label) => {
    expect(scoreNeed({ shelter: shelter(), need: need(), now: NOW, forecast: forecast(4, h) }).reasons).toContain(`Drops to 4°C by ${label}`);
  });
  it('says "tonight" when the hour is not known', () => {
    expect(scoreNeed({ shelter: shelter(), need: need(), now: NOW, forecast: forecast(4) }).reasons).toContain('Drops to 4°C tonight');
  });
});

describe('stale needs are counted lower and say why', () => {
  const rows: [number, number, string | undefined][] = [
    [0, 79, undefined], [2, 79, undefined], [3, 69, 'Need confirmed 3 h ago, so counted at 88%'], [4, 59, 'Need confirmed 4 h ago, so counted at 75%'],
    [5, 49, 'Need confirmed 5 h ago, so counted at 63%'], [6, 40, 'Need confirmed 6 h ago, so counted at 50%'], [10, 40, 'Need confirmed 10 h ago, so counted at 50%'],
  ];
  it.each(rows)('confirmed %i h ago scores %i', (h, score, reason) => {
    // 35 shortage + 25 cold + 9 children + 5 crowding + 5 distance = 79 when fresh.
    const p = scoreNeed({ shelter: shelter({ hasChildren: true }), need: need({ confirmedAt: hoursAgo(h) }), now: NOW, forecast: forecast(2), distanceKm: 10 });
    expect(p.score).toBe(score);
    if (reason) expect(p.reasons[p.reasons.length - 1]).toBe(reason);
    else expect(p.reasons.some((r) => r.startsWith('Need confirmed'))).toBe(false);
  });
});

describe('every combination stays explainable', () => {
  const missing = [0, 5, 15, 30, 45];
  const temps = [12, 8, 5, 2];
  const people: [boolean, boolean][] = [[false, false], [true, false], [false, true], [true, true]];
  const km = [undefined, 2, 9, 16];
  const grid = missing.flatMap((m) => temps.flatMap((t) => people.flatMap(([c, e]) => km.map((k) => [m, t, c, e, k] as const))));

  it.each(grid)('missing %i, low %d°C, children %s, elderly %s, %s km', (m, t, c, e, k) => {
    const args = { shelter: shelter({ hasChildren: c, hasElderly: e, occupancy: 70 }), need: need({ remaining: m }), now: NOW, forecast: forecast(t), distanceKm: k };
    const p = scoreNeed(args);
    // Bounded, and nothing to do means no score at all.
    expect(p.score).toBeGreaterThanOrEqual(0);
    expect(p.score).toBeLessThanOrEqual(100);
    if (m === 0) expect(p.score).toBe(0);
    // The total is the parts added up (fresh need, so no discount).
    if (m > 0) expect(Math.abs(p.score - p.parts.reduce((s, x) => s + x.points, 0))).toBeLessThanOrEqual(1);
    for (const x of p.parts) expect(x.points).toBeLessThanOrEqual(x.max);
    // The level is read straight off the score.
    expect(p.level).toBe(p.score >= 60 ? 'HIGH' : p.score >= 35 ? 'MEDIUM' : 'LOW');
    // Colder never ranks lower; closer never ranks lower.
    expect(scoreNeed({ ...args, forecast: forecast(t - 3) }).score).toBeGreaterThanOrEqual(p.score);
    if (k !== undefined) expect(scoreNeed({ ...args, distanceKm: Math.max(0, k - 2) }).score).toBeGreaterThanOrEqual(p.score);
  });
});

describe('reasons come most important first', () => {
  const rows: [string, Partial<Shelter>, Partial<Need>, number | undefined, number | undefined, string][] = [
    ['a big shortage', {}, { remaining: 30 }, 9, 14, 'Needs 30 more blankets'],
    ['a hard frost', {}, { remaining: 3 }, 1, 14, 'Drops to 1°C tonight'],
    ['children and elderly', { hasChildren: true, hasElderly: true }, { remaining: 2 }, 9, 14, 'Has children and elderly residents'],
    ['a short ride', {}, { remaining: 2 }, 9, 0, '0 km ride'],
  ];
  it.each(rows)('leads with %s', (_name, s, n, t, k, first) => {
    expect(scoreNeed({ shelter: shelter(s), need: need(n), now: NOW, forecast: t === undefined ? undefined : forecast(t), distanceKm: k }).reasons[0]).toBe(first);
  });
  it.each(ITEMS)('names %s in plain words', (item) => {
    const p = scoreNeed({ shelter: shelter(), need: need({ item, remaining: 4 }), now: NOW });
    expect(p.reasons[0]).toMatch(/^Needs 4 more [a-z' ]+$/);
    expect(p.item).toBe(item);
  });
});

// ------------------------------------------------------------------ runs and ranking

const points: CollectionPoint[] = [
  { id: 'P1', driveId: 'd', name: 'Desk 1', lat: 28.567, lng: 77.21, seeded: true },
  { id: 'P2', driveId: 'd', name: 'Desk 2', lat: 28.583, lng: 77.239, seeded: true },
];
const shelters: Shelter[] = [
  shelter({ id: 'S1', lat: 28.589, lng: 77.256, occupancy: 78, capacity: 80, hasChildren: true }),
  shelter({ id: 'S2', lat: 28.591, lng: 77.245, occupancy: 40, capacity: 60, hasElderly: true }),
  shelter({ id: 'S3', lat: 28.567, lng: 77.208, occupancy: 90, capacity: 100 }),
];
const bundle = (id: string, item: Item, qty: number, pointId = 'P1', state: Bundle['state'] = 'AVAILABLE'): Bundle => ({
  id, driveId: 'd', pointId, item, qty, state, createdAt: NOW, version: 1, seeded: true,
});

describe('runs offered to a volunteer', () => {
  const needs: Need[] = [
    need({ shelterId: 'S1', item: 'BLANKET', remaining: 30 }),
    need({ shelterId: 'S2', item: 'BLANKET', remaining: 10 }),
    need({ shelterId: 'S3', item: 'THERMAL', remaining: 5 }),
  ];
  const cases: [string, Bundle[], string[]][] = [
    ['a 10-blanket bundle fits both blanket shelters', [bundle('B1', 'BLANKET', 10)], ['S1', 'S2']],
    ['a 20-blanket bundle only fits the shelter missing 30', [bundle('B1', 'BLANKET', 20)], ['S1']],
    ['a 40-blanket bundle fits nowhere', [bundle('B1', 'BLANKET', 40)], []],
    ['5 thermals fit the thermal shelter', [bundle('B1', 'THERMAL', 5)], ['S3']],
    ['6 thermals overfill it', [bundle('B1', 'THERMAL', 6)], []],
    ['jackets nobody asked for', [bundle('B1', 'JACKET_ADULT', 2)], []],
    ['a reserved bundle is not offered', [bundle('B1', 'BLANKET', 10, 'P1', 'RESERVED')], []],
    ['a bundle at an unknown desk is not offered', [bundle('B1', 'BLANKET', 10, 'P9')], []],
    ['mixed bundles reach all three', [bundle('B1', 'BLANKET', 10), bundle('B2', 'THERMAL', 5)], ['S1', 'S2', 'S3']],
  ];
  it.each(cases)('%s', (_name, bundles, expected) => {
    const runs = suggestRuns({ bundles, points, shelters, needs, now: NOW, forecasts: {}, limit: 5 });
    expect(runs.map((r) => r.shelterId).sort()).toEqual(expected);
    for (const r of runs) expect(needs.find((n) => n.shelterId === r.shelterId && n.item === r.item)!.remaining).toBeGreaterThanOrEqual(r.qty);
  });

  it.each([1, 2, 3])('offers at most %i runs when asked for that many', (limit) => {
    const runs = suggestRuns({ bundles: [bundle('B1', 'BLANKET', 5), bundle('B2', 'THERMAL', 5)], points, shelters, needs, now: NOW, forecasts: {}, limit });
    expect(runs.length).toBe(Math.min(limit, 3));
  });

  it.each([['P1'], ['P2']])('offers one run per shelter and item even with many bundles at %s', (pointId) => {
    const many = Array.from({ length: 8 }, (_, i) => bundle(`B${i}`, 'BLANKET', 5, pointId));
    const runs = suggestRuns({ bundles: many, points, shelters, needs, now: NOW, forecasts: {}, limit: 10 });
    expect(new Set(runs.map((r) => `${r.shelterId}#${r.item}`)).size).toBe(runs.length);
  });

  it.each([
    [{ lat: 28.567, lng: 77.21 }], [{ lat: 28.6, lng: 77.3 }], [{ lat: 28.5, lng: 77.1 }],
  ])('adds the ride to the desk when the volunteer is at %o', (from) => {
    const near = suggestRuns({ bundles: [bundle('B1', 'BLANKET', 10)], points, shelters, needs, now: NOW, forecasts: {} });
    const withFrom = suggestRuns({ from, bundles: [bundle('B1', 'BLANKET', 10)], points, shelters, needs, now: NOW, forecasts: {} });
    for (const r of withFrom) expect(r.km).toBeGreaterThanOrEqual(near.find((x) => x.shelterId === r.shelterId)!.km - 0.05);
  });

  it('puts the highest score first, then the shorter ride', () => {
    const runs = suggestRuns({ bundles: [bundle('B1', 'BLANKET', 10), bundle('B2', 'THERMAL', 5)], points, shelters, needs, now: NOW, forecasts: {}, limit: 5 });
    for (let i = 1; i < runs.length; i++) {
      const a = runs[i - 1]!, b = runs[i]!;
      expect(a.priority.score > b.priority.score || (a.priority.score === b.priority.score && a.km <= b.km)).toBe(true);
    }
  });
});

describe('the coordinator\'s ranking', () => {
  const temps: Record<string, number>[] = [{}, { S1: 2 }, { S2: 2 }, { S3: 2 }, { S1: 9, S2: 5, S3: 1 }];
  it.each(temps)('is sorted by score for forecasts %o', (table) => {
    const forecasts = Object.fromEntries(Object.entries(table).map(([k, v]) => [k, forecast(v)]));
    const ranked = rankNeeds({ shelters, points, now: NOW, forecasts, needs: shelters.map((s) => need({ shelterId: s.id, remaining: 20 })) });
    expect(ranked).toHaveLength(3);
    for (let i = 1; i < ranked.length; i++) expect(ranked[i - 1]!.score).toBeGreaterThanOrEqual(ranked[i]!.score);
  });
  it('skips needs for shelters it doesn\'t know', () => {
    expect(rankNeeds({ shelters, points, now: NOW, forecasts: {}, needs: [need({ shelterId: 'S9' })] })).toEqual([]);
  });
  it('leaves distance out when there are no desks', () => {
    const [p] = rankNeeds({ shelters, points: [], now: NOW, forecasts: {}, needs: [need()] });
    expect(p!.distanceKm).toBeUndefined();
  });
});
