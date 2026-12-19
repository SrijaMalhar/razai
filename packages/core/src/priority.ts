import type { Bundle, CollectionPoint, Item, Need, Shelter } from './types.js';
import { ITEM_LABEL } from './types.js';
import { roadKm, roadKmEstimate } from './geo.js';

/**
 * Explainable priority. Every score is a sum of named parts with fixed weights,
 * so the same inputs always give the same number, and the UI can show why.
 *
 *   shortage    35  how much of this item is still missing (full marks at 30 items)
 *   cold        25  tonight's forecast low (0 at 10°C or warmer, full at 2°C or colder)
 *   vulnerable  15  children or elderly staying tonight
 *   crowding    10  occupancy against capacity
 *   distance    15  shorter rides score higher (0 at 15 km or more)
 *
 * The total is then multiplied by a freshness factor: a need nobody has confirmed
 * for hours is less trustworthy, so it is down-weighted and flagged for reconfirmation.
 */
export const WEIGHTS = { shortage: 35, cold: 25, vulnerable: 15, crowding: 10, distance: 15 } as const;

export const FRESH_HOURS = 2;
export const RECONFIRM_HOURS = 3;
export const STALE_HOURS = 6;

export type NeedStatus = 'VERIFIED' | 'NEEDS_RECONFIRMATION' | 'PARTIALLY_FULFILLED' | 'FULFILLED';
export type PriorityLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export interface Forecast {
  /** Forecast minimum temperature for tonight, °C. */
  minTempC: number;
  /** Local hour (0-23) when the minimum is expected. */
  coldestHour?: number;
  /** Hour by hour from now until 10 AM, local time ("YYYY-MM-DDTHH"), for the night's cold curve. */
  hours?: { at: string; tempC: number }[];
  source: 'open-meteo' | 'seeded';
  fetchedAt: string;
}

export interface PriorityPart {
  key: keyof typeof WEIGHTS;
  points: number;
  max: number;
}

export interface Priority {
  shelterId: string;
  item: Item;
  score: number;
  level: PriorityLevel;
  status: NeedStatus;
  freshness: number;
  hoursSinceConfirmed: number;
  parts: PriorityPart[];
  /** Plain-language reasons, most important first. */
  reasons: string[];
  distanceKm?: number;
  forecast?: Forecast;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round1 = (x: number) => Math.round(x * 10) / 10;

export function hoursBetween(fromIso: string, toIso: string): number {
  return Math.max(0, (Date.parse(toIso) - Date.parse(fromIso)) / 3_600_000);
}

export function freshnessFactor(hours: number): number {
  if (hours <= FRESH_HOURS) return 1;
  if (hours >= STALE_HOURS) return 0.5;
  // Linear from 1.0 at 2 h to 0.5 at 6 h.
  return 1 - ((hours - FRESH_HOURS) / (STALE_HOURS - FRESH_HOURS)) * 0.5;
}

export function needStatus(need: Need, nowIso: string): NeedStatus {
  if (need.requested > 0 && need.received >= need.requested) return 'FULFILLED';
  if (hoursBetween(need.confirmedAt, nowIso) > RECONFIRM_HOURS) return 'NEEDS_RECONFIRMATION';
  if (need.received > 0) return 'PARTIALLY_FULFILLED';
  return 'VERIFIED';
}

function hourLabel(h: number): string {
  const suffix = h < 12 ? 'AM' : 'PM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh} ${suffix}`;
}

export function scoreNeed(args: {
  shelter: Shelter;
  need: Need;
  now: string;
  forecast?: Forecast;
  /** Road km for the run (volunteer -> pickup -> shelter, or pickup -> shelter). */
  distanceKm?: number;
}): Priority {
  const { shelter, need, now, forecast, distanceKm } = args;
  const missing = Math.max(0, need.remaining);

  const shortage = WEIGHTS.shortage * clamp(missing / 30, 0, 1);
  const cold = forecast ? WEIGHTS.cold * clamp((10 - forecast.minTempC) / 8, 0, 1) : 0;
  const vulnerable = WEIGHTS.vulnerable * ((shelter.hasChildren ? 0.6 : 0) + (shelter.hasElderly ? 0.4 : 0));
  const crowding = WEIGHTS.crowding * clamp(shelter.capacity > 0 ? shelter.occupancy / shelter.capacity : 0, 0, 1);
  const distance = distanceKm === undefined ? 0 : WEIGHTS.distance * clamp(1 - distanceKm / 15, 0, 1);

  const hours = hoursBetween(need.confirmedAt, now);
  const freshness = freshnessFactor(hours);
  const raw = shortage + cold + vulnerable + crowding + distance;
  const score = missing === 0 ? 0 : Math.round(raw * freshness);

  const parts: PriorityPart[] = [
    { key: 'shortage', points: round1(shortage), max: WEIGHTS.shortage },
    { key: 'cold', points: round1(cold), max: WEIGHTS.cold },
    { key: 'vulnerable', points: round1(vulnerable), max: WEIGHTS.vulnerable },
    { key: 'crowding', points: round1(crowding), max: WEIGHTS.crowding },
    { key: 'distance', points: round1(distance), max: WEIGHTS.distance },
  ];

  const reasons: { weight: number; text: string }[] = [];
  if (missing > 0) reasons.push({ weight: shortage, text: `Needs ${missing} more ${ITEM_LABEL[need.item].toLowerCase()}` });
  if (forecast) {
    const when = forecast.coldestHour !== undefined ? ` by ${hourLabel(forecast.coldestHour)}` : ' tonight';
    reasons.push({ weight: cold, text: `Drops to ${forecast.minTempC}°C${when}` });
  } else {
    reasons.push({ weight: 0, text: 'Forecast unavailable, cold not counted' });
  }
  if (shelter.hasChildren || shelter.hasElderly) {
    const who = [shelter.hasChildren ? 'children' : '', shelter.hasElderly ? 'elderly residents' : ''].filter(Boolean).join(' and ');
    reasons.push({ weight: vulnerable, text: `Has ${who}` });
  }
  if (shelter.capacity > 0 && shelter.occupancy / shelter.capacity >= 0.9) {
    reasons.push({ weight: crowding, text: `Nearly full: ${shelter.occupancy} of ${shelter.capacity}` });
  }
  if (distanceKm !== undefined) reasons.push({ weight: distance, text: `${round1(distanceKm)} km ride` });
  reasons.sort((a, b) => b.weight - a.weight);
  const texts = reasons.map((r) => r.text);
  if (freshness < 1) texts.push(`Need confirmed ${Math.floor(hours)} h ago, so counted at ${Math.round(freshness * 100)}%`);

  const level: PriorityLevel = score >= 60 ? 'HIGH' : score >= 35 ? 'MEDIUM' : 'LOW';
  return {
    shelterId: shelter.id,
    item: need.item,
    score,
    level,
    status: needStatus(need, now),
    freshness,
    hoursSinceConfirmed: round1(hours),
    parts,
    reasons: texts,
    distanceKm: distanceKm === undefined ? undefined : round1(distanceKm),
    forecast,
  };
}

export interface RunOption {
  bundleId: string;
  pointId: string;
  shelterId: string;
  item: Item;
  qty: number;
  km: number;
  priority: Priority;
  /** Set when this is the volunteer's run in tonight's Frostline plan. */
  planned?: { arriveAt: string; beforeColdest: boolean };
}

/**
 * Best single-pickup, single-drop runs for a volunteer. A run is only offered when the
 * shelter's remaining need can take the whole bundle, so claiming it can never over-fill.
 */
export function suggestRuns(args: {
  from?: { lat: number; lng: number };
  bundles: Bundle[];
  points: CollectionPoint[];
  shelters: Shelter[];
  needs: Need[];
  now: string;
  forecasts: Record<string, Forecast | undefined>;
  limit?: number;
}): RunOption[] {
  const { bundles, points, shelters, needs, now, forecasts } = args;
  const pointById = new Map(points.map((p) => [p.id, p]));
  const shelterById = new Map(shelters.map((s) => [s.id, s]));
  const options: RunOption[] = [];

  for (const b of bundles) {
    if (b.state !== 'AVAILABLE') continue;
    const point = pointById.get(b.pointId);
    if (!point) continue;
    for (const need of needs) {
      if (need.item !== b.item || need.remaining < b.qty) continue;
      const shelter = shelterById.get(need.shelterId);
      if (!shelter) continue;
      const toPoint = args.from ? roadKmEstimate(args.from, point) : 0;
      const km = toPoint + roadKm(point, shelter);
      const priority = scoreNeed({ shelter, need, now, forecast: forecasts[shelter.id], distanceKm: km });
      options.push({ bundleId: b.id, pointId: point.id, shelterId: shelter.id, item: b.item, qty: b.qty, km: priority.distanceKm ?? km, priority });
    }
  }

  options.sort((a, b) => b.priority.score - a.priority.score || a.km - b.km || a.bundleId.localeCompare(b.bundleId));
  // One option per shelter+item, so the list shows real alternatives rather than ten bundles for the same need.
  const seen = new Set<string>();
  const out: RunOption[] = [];
  for (const o of options) {
    const key = `${o.shelterId}#${o.item}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(o);
    if (out.length >= (args.limit ?? 3)) break;
  }
  return out;
}

/** Shelter list for the coordinator: one row per need with something still missing, highest priority first. */
export function rankNeeds(args: {
  shelters: Shelter[];
  needs: Need[];
  points: CollectionPoint[];
  now: string;
  forecasts: Record<string, Forecast | undefined>;
}): Priority[] {
  const shelterById = new Map(args.shelters.map((s) => [s.id, s]));
  const out: Priority[] = [];
  for (const need of args.needs) {
    const shelter = shelterById.get(need.shelterId);
    if (!shelter) continue;
    // Distance from the nearest collection point, so the ranking is about the shelter, not one volunteer.
    const nearest = args.points.length
      ? Math.min(...args.points.map((p) => roadKm(p, shelter)))
      : undefined;
    out.push(scoreNeed({ shelter, need, now: args.now, forecast: args.forecasts[shelter.id], distanceKm: nearest }));
  }
  return out.sort((a, b) => b.score - a.score);
}
