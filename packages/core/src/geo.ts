const EARTH_KM = 6371;

/** Straight-line distance in km. */
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Road distance estimate when no routing service is available.
 * Delhi roads run about 1.35x the straight line on short trips.
 */
export function roadKmEstimate(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  return haversineKm(a, b) * 1.35;
}

/** Scooter ride minutes at an average 20 km/h through night traffic. */
export function rideMinutes(km: number): number {
  return Math.ceil((km / 20) * 60);
}

/** A ride between a collection point and a shelter, from a routing service. */
export interface RoadLeg {
  km: number;
  minutes: number;
}

type Place = { id?: string; lat: number; lng: number };

/**
 * Road routes for this drive, keyed "pointId>shelterId". Filled from Amazon Location Service in the cloud
 * (see amplify/functions/shared/roads.ts). Empty locally and whenever the service can't be reached,
 * and then every distance falls back to the estimate above.
 */
const legs = new Map<string, RoadLeg>();

export function useRoadLegs(table: Map<string, RoadLeg>): void {
  legs.clear();
  for (const [k, v] of table) legs.set(k, v);
}

const legFor = (a: Place, b: Place) => (a.id && b.id ? legs.get(`${a.id}>${b.id}`) : undefined);

/** Road km between a collection point and a shelter: the routed distance when known, else the estimate. */
export function roadKm(a: Place, b: Place): number {
  return legFor(a, b)?.km ?? roadKmEstimate(a, b);
}

/** Ride minutes between a collection point and a shelter: the routed time when known, else the estimate. */
export function roadMinutes(a: Place, b: Place): number {
  const leg = legFor(a, b);
  return leg ? Math.ceil(leg.minutes) : rideMinutes(roadKmEstimate(a, b));
}

/** Where tonight's distances come from, for the screens to say so. */
export function distanceSource(): 'amazon-location' | 'estimate' {
  return legs.size ? 'amazon-location' : 'estimate';
}
