import type { Forecast } from './priority.js';
import type { Shelter } from './types.js';

export interface ForecastProvider {
  /** Forecast per shelter id. Missing entries mean "unavailable", never a guess. */
  get(shelters: Shelter[]): Promise<Record<string, Forecast | undefined>>;
  /** Last result without a network call, for synchronous scoring paths. */
  cached(): Record<string, Forecast | undefined>;
}

interface OpenMeteoHourly {
  hourly?: { time?: string[]; temperature_2m?: number[] };
}

/**
 * Tonight's low from Open-Meteo (free, no key). "Tonight" = from now until 10 AM local time.
 * Shelters within ~2 km share a grid cell, so we round coordinates and fetch each cell once.
 */
export class OpenMeteoForecasts implements ForecastProvider {
  private cache = new Map<string, { at: number; value: Forecast | undefined }>();
  private last: Record<string, Forecast | undefined> = {};

  constructor(
    private readonly opts: { ttlMs?: number; fetchImpl?: typeof fetch; now?: () => Date; timeoutMs?: number } = {},
  ) {}

  cached() {
    return this.last;
  }

  async get(shelters: Shelter[]) {
    const out: Record<string, Forecast | undefined> = {};
    await Promise.all(
      shelters.map(async (s) => {
        out[s.id] = await this.forCell(Math.round(s.lat * 50) / 50, Math.round(s.lng * 50) / 50);
      }),
    );
    this.last = out;
    return out;
  }

  private async forCell(lat: number, lng: number): Promise<Forecast | undefined> {
    const key = `${lat},${lng}`;
    const now = (this.opts.now ?? (() => new Date()))();
    const hit = this.cache.get(key);
    if (hit && now.getTime() - hit.at < (this.opts.ttlMs ?? 30 * 60_000)) return hit.value;
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&hourly=temperature_2m&timezone=Asia%2FKolkata&forecast_days=2`;
    let value: Forecast | undefined;
    try {
      const res = await (this.opts.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(this.opts.timeoutMs ?? 4000) });
      if (res.ok) value = tonightsLow((await res.json()) as OpenMeteoHourly, now);
    } catch {
      value = undefined;
    }
    // Cache failures briefly too, so a dead API doesn't slow every request.
    this.cache.set(key, { at: value ? now.getTime() : now.getTime() - (this.opts.ttlMs ?? 30 * 60_000) + 60_000, value });
    return value;
  }
}

/** Pick the minimum hourly temperature between now and 10:00 IST tomorrow. Times from Open-Meteo are local (IST). */
export function tonightsLow(body: OpenMeteoHourly, now: Date): Forecast | undefined {
  const times = body.hourly?.time ?? [];
  const temps = body.hourly?.temperature_2m ?? [];
  const ist = new Date(now.getTime() + 330 * 60_000);
  const nowLocal = ist.toISOString().slice(0, 13); // YYYY-MM-DDTHH in IST
  const end = new Date(ist);
  if (ist.getUTCHours() >= 10) end.setUTCDate(end.getUTCDate() + 1);
  end.setUTCHours(10, 0, 0, 0);
  const endLocal = end.toISOString().slice(0, 13);
  let best: { t: number; hour: number } | undefined;
  const curve: { at: string; tempC: number }[] = [];
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!.slice(0, 13);
    const temp = temps[i];
    if (temp === undefined || temp === null || t < nowLocal || t > endLocal) continue;
    curve.push({ at: t, tempC: Math.round(temp * 10) / 10 });
    if (!best || temp < best.t) best = { t: temp, hour: Number(t.slice(11, 13)) };
  }
  if (!best) return undefined;
  return { minTempC: Math.round(best.t * 10) / 10, coldestHour: best.hour, hours: curve, source: 'open-meteo', fetchedAt: now.toISOString() };
}

/**
 * The temperature at a place right now, from Open-Meteo, rounded to a whole degree.
 * Used for the donor receipt. Returns nothing on any failure: the receipt then simply leaves the line out.
 */
export async function currentTempC(
  lat: number,
  lng: number,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<number | undefined> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lng.toFixed(2)}&current=temperature_2m`;
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(opts.timeoutMs ?? 3000) });
    if (!res.ok) return undefined;
    const t = ((await res.json()) as { current?: { temperature_2m?: number } }).current?.temperature_2m;
    return typeof t === 'number' && Number.isFinite(t) ? Math.round(t) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A made-up but plausible winter night for the seeded forecast: 5 degrees above the low in the evening,
 * bottoming out at 5 AM, warming after sunrise. Only used where the UI already says "seeded forecast".
 */
export function seededCurve(minTempC: number, now: Date): { at: string; tempC: number }[] {
  const ist = new Date(now.getTime() + 330 * 60_000);
  ist.setUTCMinutes(0, 0, 0);
  const out: { at: string; tempC: number }[] = [];
  for (let i = 0; i < 24; i++) {
    const t = new Date(ist.getTime() + i * 3_600_000);
    const h = t.getUTCHours();
    // Hours past 6 PM, wrapped so 5 AM is 11 hours in.
    const since6pm = (h - 18 + 24) % 24;
    const fall = since6pm <= 11 ? Math.sin((since6pm / 11) * (Math.PI / 2)) : 1 - (since6pm - 11) / 5;
    out.push({ at: t.toISOString().slice(0, 13), tempC: Math.round((minTempC + 5 * (1 - Math.max(0, fall))) * 10) / 10 });
    if (h === 10) break;
  }
  return out;
}

/** Explicitly labelled stand-in for offline demos. The UI shows "Seeded forecast" wherever this is used. */
export class SeededForecasts implements ForecastProvider {
  constructor(private readonly table: Record<string, number>, private readonly now: () => Date = () => new Date()) {}
  private build(shelters: Shelter[]) {
    const out: Record<string, Forecast | undefined> = {};
    for (const s of shelters) {
      const t = this.table[s.id];
      out[s.id] = t === undefined ? undefined : { minTempC: t, coldestHour: 5, hours: seededCurve(t, this.now()), source: 'seeded', fetchedAt: this.now().toISOString() };
    }
    return out;
  }
  private last: Record<string, Forecast | undefined> = {};
  async get(shelters: Shelter[]) {
    this.last = this.build(shelters);
    return this.last;
  }
  cached() {
    return this.last;
  }
}
