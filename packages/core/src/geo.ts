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
 * Delhi roads run about 1.35x the straight line on short trips; Amazon Location Service replaces this in the cloud.
 */
export function roadKmEstimate(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  return haversineKm(a, b) * 1.35;
}

/** Scooter ride minutes at an average 20 km/h through night traffic. */
export function rideMinutes(km: number): number {
  return Math.ceil((km / 20) * 60);
}
