import { useEffect, useState } from 'react';

export function Countdown({ until, className }: { until: string; className?: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((Date.parse(until) - now) / 1000));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return (
    <span className={className} aria-label={`${Math.ceil(s / 60)} minutes left`}>
      {mm}:{ss}
    </span>
  );
}
