import { describe, expect, it } from 'vitest';
import { currentTempC, OpenMeteoForecasts, tonightsLow } from '../src/forecast.js';

const hours = (start: string, temps: number[]) => ({
  hourly: {
    time: temps.map((_, i) => {
      const d = new Date(Date.parse(`${start}:00Z`) + i * 3_600_000);
      return d.toISOString().slice(0, 16);
    }),
    temperature_2m: temps,
  },
});

describe('tonight\'s low', () => {
  it('takes the coldest hour between now and 10 AM IST', () => {
    // 9 PM IST on 18 Dec. Hourly series starting 18 Dec 00:00 local.
    const temps = Array.from({ length: 48 }, (_, i) => 15 - (i >= 21 && i <= 30 ? i - 20 : 0));
    const f = tonightsLow(hours('2026-12-18T00:00', temps), new Date('2026-12-18T21:00:00+05:30'));
    expect(f).toMatchObject({ minTempC: 5, coldestHour: 6, source: 'open-meteo' });
  });

  it('returns nothing rather than guessing when the API fails', async () => {
    const provider = new OpenMeteoForecasts({ fetchImpl: (async () => { throw new Error('offline'); }) as typeof fetch });
    const out = await provider.get([{ id: 'S1', driveId: 'd', name: 'x', area: 'x', lat: 28.5, lng: 77.2, capacity: 1, occupancy: 1, hasChildren: false, hasElderly: false, seeded: true }]);
    expect(out.S1).toBeUndefined();
  });
});

describe('temperature right now, for the receipt', () => {
  it('reads Open-Meteo and rounds to a whole degree', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ current: { temperature_2m: 5.4 } }))) as typeof fetch;
    expect(await currentTempC(28.67, 77.23, { fetchImpl })).toBe(5);
  });

  it('returns nothing when the API fails or answers oddly', async () => {
    const down = (async () => { throw new Error('offline'); }) as typeof fetch;
    const odd = (async () => new Response(JSON.stringify({ current: {} }))) as typeof fetch;
    expect(await currentTempC(28.67, 77.23, { fetchImpl: down })).toBeUndefined();
    expect(await currentTempC(28.67, 77.23, { fetchImpl: odd })).toBeUndefined();
  });
});
