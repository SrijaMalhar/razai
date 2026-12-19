/** Distances and ride times between real Delhi places the drive uses, checked against known straight-line distances. */
import { afterEach, describe, expect, it } from 'vitest';
import { distanceSource, haversineKm, rideMinutes, roadKm, roadKmEstimate, roadMinutes, useRoadLegs } from '../src/geo.js';

const PLACES = {
  saraiKaleKhan: { lat: 28.589, lng: 77.256 },
  nizamuddin: { lat: 28.591, lng: 77.245 },
  aiims: { lat: 28.5672, lng: 77.208 },
  hostel: { lat: 28.5672, lng: 77.21 },
  gurudwara: { lat: 28.583, lng: 77.239 },
  kashmereGate: { lat: 28.6675, lng: 77.2285 },
  indiaGate: { lat: 28.6129, lng: 77.2295 },
} as const;
type Name = keyof typeof PLACES;

describe('straight-line distance', () => {
  // Expected values worked out independently (great-circle, R = 6371 km), to 10 m.
  const rows: [Name, Name, number][] = [
    ['saraiKaleKhan', 'nizamuddin', 1.1], ['aiims', 'hostel', 0.2], ['hostel', 'gurudwara', 3.33], ['gurudwara', 'saraiKaleKhan', 1.79],
    ['aiims', 'saraiKaleKhan', 5.28], ['indiaGate', 'kashmereGate', 6.07], ['aiims', 'kashmereGate', 11.33], ['indiaGate', 'nizamuddin', 2.87],
  ];
  it.each(rows)('%s to %s is about %d km', (a, b, km) => {
    expect(haversineKm(PLACES[a], PLACES[b])).toBeCloseTo(km, 1);
  });
  const names = Object.keys(PLACES) as Name[];
  const pairs = names.flatMap((a) => names.map((b) => [a, b] as const));
  it.each(pairs)('%s to %s is the same both ways, never negative, and zero only for one place', (a, b) => {
    const d = haversineKm(PLACES[a], PLACES[b]);
    expect(d).toBeCloseTo(haversineKm(PLACES[b], PLACES[a]), 9);
    expect(d).toBeGreaterThanOrEqual(0);
    if (a === b) expect(d).toBe(0);
    else expect(d).toBeGreaterThan(0);
  });
  it.each([
    [{ lat: 0, lng: 0 }, { lat: 0, lng: 180 }, 20015.1], [{ lat: 90, lng: 0 }, { lat: -90, lng: 0 }, 20015.1], [{ lat: 0, lng: 0 }, { lat: 1, lng: 0 }, 111.19],
  ])('far-apart points: %o to %o is %d km', (a, b, km) => {
    expect(haversineKm(a, b)).toBeCloseTo(km, 0);
  });
});

describe('road estimates and ride times', () => {
  const kms = [0, 0.5, 1, 2, 3.3, 5, 7.5, 10, 12, 15, 20];
  it.each(kms)('a %d km straight line is estimated as 1.35x on the road', (km) => {
    const b = { lat: 28.6 + km / 111.195, lng: 77.2 };
    expect(roadKmEstimate({ lat: 28.6, lng: 77.2 }, b)).toBeCloseTo(km * 1.35, 2);
  });
  const rides: [number, number][] = [[0, 0], [0.1, 1], [1, 3], [3.3, 10], [3.34, 11], [5, 15], [6.7, 21], [10, 30], [15, 45], [20, 60], [33.3, 100]];
  it.each(rides)('%d km at 20 km/h rounds up to %i min', (km, min) => {
    expect(rideMinutes(km)).toBe(min);
  });
});

describe('routed legs from Amazon Location', () => {
  afterEach(() => useRoadLegs(new Map()));
  const legs: [number, number][] = [[2.4, 7.2], [4.1, 12], [6.6, 19.5], [9.9, 31.01]];
  it.each(legs)('uses a routed %d km, %d min leg when it has one', (km, minutes) => {
    useRoadLegs(new Map([['P1>S1', { km, minutes }]]));
    const p = { id: 'P1', ...PLACES.hostel };
    const s = { id: 'S1', ...PLACES.saraiKaleKhan };
    expect(roadKm(p, s)).toBe(km);
    expect(roadMinutes(p, s)).toBe(Math.ceil(minutes));
    expect(distanceSource()).toBe('amazon-location');
  });
  it.each([
    ['the reverse direction', 'S1', 'P1'], ['another desk', 'P2', 'S1'], ['another shelter', 'P1', 'S2'],
  ])('falls back to the estimate for %s', (_name, from, to) => {
    useRoadLegs(new Map([['P1>S1', { km: 1, minutes: 1 }]]));
    const a = { id: from, ...PLACES.hostel };
    const b = { id: to, ...PLACES.saraiKaleKhan };
    expect(roadKm(a, b)).toBeCloseTo(roadKmEstimate(a, b), 9);
    expect(roadMinutes(a, b)).toBe(rideMinutes(roadKmEstimate(a, b)));
  });
  it('falls back for places with no id', () => {
    useRoadLegs(new Map([['P1>S1', { km: 1, minutes: 1 }]]));
    expect(roadKm(PLACES.hostel, PLACES.saraiKaleKhan)).toBeCloseTo(roadKmEstimate(PLACES.hostel, PLACES.saraiKaleKhan), 9);
  });
  it('says the distances are estimated once the table is empty again', () => {
    useRoadLegs(new Map([['P1>S1', { km: 1, minutes: 1 }]]));
    useRoadLegs(new Map());
    expect(distanceSource()).toBe('estimate');
  });
});
