import type { Forecast } from '@razai/core/priority';

const hourLabel = (at: string) => {
  const h = Number(at.slice(11, 13));
  return `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
};

/**
 * Tonight's temperature, hour by hour, for the coldest shelter on the drive. The dot marks now, the low is
 * called out, because "it gets to 4 degrees at 5 AM" is the reason every run tonight matters.
 */
export function ColdCurve({ forecasts }: { forecasts: Record<string, Forecast | undefined> }) {
  const list = Object.values(forecasts).filter((f): f is Forecast => !!f);
  if (!list.length) return <div className="cold none">No forecast right now, so cold isn't counted in priorities.</div>;
  const coldest = list.reduce((a, b) => (b.minTempC < a.minTempC ? b : a));
  const hours = coldest.hours ?? [];
  const seeded = coldest.source === 'seeded';
  const lowAt = coldest.coldestHour !== undefined ? `${coldest.coldestHour % 12 || 12} ${coldest.coldestHour < 12 ? 'AM' : 'PM'}` : '';
  const W = 300, H = 54, pad = 6;
  const temps = hours.map((h) => h.tempC);
  const lo = Math.min(...temps, coldest.minTempC), hi = Math.max(...temps, coldest.minTempC + 1);
  const x = (i: number) => pad + (i / Math.max(1, hours.length - 1)) * (W - 2 * pad);
  const y = (t: number) => pad + ((hi - t) / (hi - lo)) * (H - 2 * pad - 12);
  const d = hours.map((h, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(h.tempC).toFixed(1)}`).join(' ');
  const lowIdx = temps.indexOf(Math.min(...temps));
  const now = hours[0];
  return (
    <div className="cold" title={seeded ? 'Seeded forecast for an offline demo' : 'Hourly forecast from Open-Meteo'}>
      <div className="cold-top">
        <span>
          Tonight <b>{now ? `${Math.round(now.tempC)}°C` : ''}</b> now
        </span>
        <span>
          coldest <b className="low">{Math.round(coldest.minTempC)}°C</b> at {lowAt}
        </span>
      </div>
      {hours.length > 1 && (
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} aria-hidden>
          <path d={`${d} L${x(hours.length - 1)},${H - 12} L${x(0)},${H - 12} Z`} className="cold-fill" />
          <path d={d} className="cold-line" />
          <circle cx={x(0)} cy={y(hours[0]!.tempC)} r="4" className="cold-now" />
          {lowIdx >= 0 && <circle cx={x(lowIdx)} cy={y(temps[lowIdx]!)} r="4" className="cold-low" />}
          <text x={x(0)} y={H - 1} className="cold-tick">{now ? hourLabel(now.at) : ''}</text>
          <text x={x(hours.length - 1)} y={H - 1} textAnchor="end" className="cold-tick">{hourLabel(hours[hours.length - 1]!.at)}</text>
        </svg>
      )}
      <div className="cold-src">{seeded ? 'Seeded forecast, for the demo' : 'Open-Meteo forecast'}</div>
    </div>
  );
}
