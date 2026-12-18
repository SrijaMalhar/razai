import { afterEach, describe, expect, it } from 'vitest';
import { distanceSource, roadKm, roadKmEstimate, roadMinutes, rideMinutes, useRoadLegs } from '../src/geo.js';

const point = { id: 'P1', lat: 28.6889, lng: 77.2096 };
const shelter = { id: 'S1', lat: 28.6675, lng: 77.228 };

afterEach(() => useRoadLegs(new Map()));

describe('road distances', () => {
  it('uses the estimate, and says so, when no routes are loaded', () => {
    expect(distanceSource()).toBe('estimate');
    expect(roadKm(point, shelter)).toBeCloseTo(roadKmEstimate(point, shelter), 6);
    expect(roadMinutes(point, shelter)).toBe(rideMinutes(roadKmEstimate(point, shelter)));
  });

  it('uses the routed ride for a point and shelter once routes are loaded', () => {
    useRoadLegs(new Map([['P1>S1', { km: 4.2, minutes: 13.4 }]]));
    expect(distanceSource()).toBe('amazon-location');
    expect(roadKm(point, shelter)).toBe(4.2);
    expect(roadMinutes(point, shelter)).toBe(14);
    // A pair the routes don't cover still gets the estimate.
    const other = { id: 'S2', lat: 28.65, lng: 77.23 };
    expect(roadKm(point, other)).toBeCloseTo(roadKmEstimate(point, other), 6);
  });
});
