import { useEffect, useState } from 'react';

/**
 * The volunteer's own run as one stitched thread: desk on the left, shelter on the right, and a dot for
 * them that moves along as the ride goes on. Dashed until the shelter confirms, like on the coordinator's map.
 */
export function RideThread(props: { from: string; to: string; pickedUpAt?: string; expectedBy?: string; score?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  let p = 0;
  let eta: string | undefined;
  if (props.pickedUpAt) {
    const start = Date.parse(props.pickedUpAt);
    // expectedBy is pickup + estimated ride + 20 spare minutes, so the ride itself ends 20 minutes earlier.
    const end = props.expectedBy ? Date.parse(props.expectedBy) - 20 * 60_000 : start + 12 * 60_000;
    p = Math.min(0.92, Math.max(0.08, (now - start) / Math.max(60_000, end - start)));
    eta = new Date(end).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  }
  const x0 = 24, x1 = 296, y = 34;
  const cx = x0 + (x1 - x0) * p;
  const lift = Math.sin(Math.PI * p) * -14;
  return (
    <figure className="ride-thread" aria-label={`From ${props.from} to ${props.to}${eta ? `, arriving about ${eta}` : ''}`}>
      <svg viewBox="0 0 320 64" width="100%" aria-hidden>
        <path d={`M${x0},${y} Q160,${y - 28} ${x1},${y}`} className="rt-line" />
        <rect x={x0 - 10} y={y - 10} width="20" height="20" rx="5" className="rt-desk" />
        <circle cx={x1} cy={y} r="13" className="rt-shelter" />
        {props.score !== undefined && <text x={x1} y={y + 4} textAnchor="middle" className="rt-score">{props.score}</text>}
        {props.pickedUpAt && (
          <g transform={`translate(${cx} ${y + lift - p * (1 - p) * 0})`}>
            <circle r="11" className="rt-glow" />
            <circle r="6" className="rt-me" />
          </g>
        )}
      </svg>
      <figcaption>
        <span>{props.from}</span>
        {eta ? <b>about {eta}</b> : null}
        <span>{props.to}</span>
      </figcaption>
    </figure>
  );
}
