/**
 * Road distances and scooter ride times from Amazon Location Service (Routes, CalculateRouteMatrix).
 * One call covers every collection point to every shelter of the drive; the answer is kept for 6 hours,
 * since points and shelters don't move during a night. If the call fails, the screens keep using the
 * straight-line estimate and say so; nothing waits on this.
 */
import { CalculateRouteMatrixCommand, GeoRoutesClient } from '@aws-sdk/client-geo-routes';
import { useRoadLegs, type CollectionPoint, type RoadLeg, type Shelter } from '@razai/core';
import { fastFail } from './runtime';

const client = new GeoRoutesClient({ region: process.env.AWS_REGION ?? 'ap-south-1', ...fastFail });
const FRESH_MS = 6 * 3_600_000;
const RETRY_MS = 10 * 60_000;
// The Unbounded route matrix takes at most 15 origins and 100 routes in all.
const MAX_ORIGINS = 15;
const MAX_ROUTES = 100;

let loadedKey = '';
let nextTryAt = 0;
let inFlight: Promise<void> | undefined;

export const roads = {
  async refresh(points: CollectionPoint[], shelters: Shelter[]): Promise<void> {
    const key = [...points.map((p) => `${p.id}@${p.lat},${p.lng}`), '|', ...shelters.map((s) => `${s.id}@${s.lat},${s.lng}`)].join(';');
    // Same drive and still fresh (or a failure being waited out): nothing to do.
    if (key === loadedKey && Date.now() < nextTryAt) return;
    inFlight ??= load(points, shelters, key).finally(() => (inFlight = undefined));
    await inFlight;
  },
};

async function load(points: CollectionPoint[], shelters: Shelter[], key: string): Promise<void> {
  const origins = points.slice(0, MAX_ORIGINS);
  const dests = shelters.slice(0, Math.floor(MAX_ROUTES / Math.max(1, origins.length)));
  if (!origins.length || !dests.length) return;
  try {
    const res = await client.send(
      new CalculateRouteMatrixCommand({
        Origins: origins.map((p) => ({ Position: [p.lng, p.lat] })),
        Destinations: dests.map((s) => ({ Position: [s.lng, s.lat] })),
        RoutingBoundary: { Unbounded: true },
        TravelMode: 'Scooter',
      }),
    );
    const table = new Map<string, RoadLeg>();
    (res.RouteMatrix ?? []).forEach((row, i) =>
      row.forEach((cell, j) => {
        // Distance is in metres and Duration in seconds; a cell with an Error has no route.
        if (cell.Error || cell.Distance === undefined || cell.Duration === undefined) return;
        table.set(`${origins[i]!.id}>${dests[j]!.id}`, { km: Math.round(cell.Distance / 100) / 10, minutes: cell.Duration / 60 });
      }),
    );
    useRoadLegs(table);
    loadedKey = key;
    nextTryAt = Date.now() + (table.size ? FRESH_MS : RETRY_MS);
    console.log(JSON.stringify({ roads: 'amazon-location', routes: table.size, errors: res.ErrorCount ?? 0 }));
  } catch (e) {
    // Keep whatever was loaded before (or the estimate) and try again in a few minutes.
    loadedKey = key;
    nextTryAt = Date.now() + RETRY_MS;
    console.warn('[roads] route matrix failed, using the estimate', (e as Error).name, (e as Error).message);
  }
}
