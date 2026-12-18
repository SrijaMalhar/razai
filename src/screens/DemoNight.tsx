import { useEffect, useMemo, useState } from 'react';
import type { Bundle, Snapshot } from '@razai/core/types';
import type { BalanceReport } from '@razai/core/balance';
import type { Priority } from '@razai/core/priority';
import { NightMap } from '../components/NightMap';
import { LedgerStrip } from '../components/LedgerStrip';
import './landing.css';
import './demo.css';

interface Phone {
  who: string;
  kind: 'runs' | 'taken' | 'redirect' | 'delivered' | 'caretaker';
  title: string;
  lines: string[];
  score?: number;
  button?: string;
}
interface Frame {
  clock: string;
  title: string;
  caption: string;
  focus?: string;
  phone?: Phone;
  dash: { snapshot: Snapshot; balance: BalanceReport; priorities: Priority[]; now: string };
}

const STEP_MS = 7500;

/**
 * "Watch a drive night": a night recorded through the real API (scripts/record-night.ts), played back on the
 * night map. Anyone can watch it without an account. The frames are the dashboard exactly as the API returned it.
 */
export function DemoNight({ onOpenApp }: { onOpenApp: () => void }) {
  const [frames, setFrames] = useState<Frame[]>();
  const [failed, setFailed] = useState(false);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    fetch('/demo/night.json')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { frames: Frame[] }) => setFrames(d.frames))
      .catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    if (!frames || !playing) return;
    if (i >= frames.length - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setI((x) => Math.min(frames.length - 1, x + 1)), STEP_MS);
    return () => clearTimeout(t);
  }, [frames, playing, i]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!frames) return;
      if (e.key === 'ArrowRight') { setPlaying(false); setI((x) => Math.min(frames.length - 1, x + 1)); }
      if (e.key === 'ArrowLeft') { setPlaying(false); setI((x) => Math.max(0, x - 1)); }
      if (e.key === ' ' && (e.target as HTMLElement)?.tagName !== 'BUTTON') { e.preventDefault(); setPlaying((p) => !p); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [frames]);

  // The recording takes a minute, so riders would never leave the desk. Move each one along its thread
  // by how far through its ride the story is: from the frame it set off to the frame it arrived.
  const progress = useMemo(() => {
    if (!frames) return () => 0.5;
    const span = new Map<string, { from: number; to: number }>();
    frames.forEach((f, idx) => {
      for (const b of f.dash.snapshot.bundles) {
        if (b.state !== 'IN_TRANSIT') continue;
        const s = span.get(b.id);
        span.set(b.id, { from: s ? s.from : idx, to: idx });
      }
    });
    return (b: Bundle) => {
      const s = span.get(b.id);
      if (!s) return 0.5;
      return 0.15 + (0.7 * (i - s.from + 1)) / (s.to - s.from + 2);
    };
  }, [frames, i]);

  if (failed) return <div className="empty">The recorded night didn't load. Reload the page to try again.</div>;
  if (!frames) return <div className="empty">Loading the night…</div>;
  const f = frames[i]!;
  const s = f.dash.snapshot;
  const go = (n: number) => {
    setPlaying(false);
    setI(n);
  };

  return (
    <div className="demo">
      <header className="demo-top">
        <a className="lp-brand" href="#/">
          <span className="lp-logo" aria-hidden />
          <b>Razai</b>
        </a>
        <span className="demo-label">A drive night, recorded through the real app on demo data</span>
        <div className="demo-actions">
          <a className="btn quiet" href="#/">Back</a>
          <button className="btn warm small" onClick={onOpenApp}>Open Razai</button>
        </div>
      </header>

      <div className="demo-ledger">
        <LedgerStrip balance={f.dash.balance} />
      </div>

      <div className="demo-body">
        <section className="story" aria-live="polite">
          <div className="story-clock">{f.clock}</div>
          <h1 key={`t${i}`} className="story-title">{f.title}</h1>
          <p key={`c${i}`} className="story-caption">{f.caption}</p>
          {f.phone && <MiniPhone key={`p${i}`} p={f.phone} />}
        </section>
        <div className="demo-map">
          <NightMap
            shelters={s.shelters}
            points={s.points}
            bundles={s.bundles}
            needs={s.needs}
            priorities={f.dash.priorities}
            volunteers={s.volunteers}
            suggestions={s.suggestions}
            now={f.dash.now}
            focus={f.focus}
            rideProgress={progress}
          />
        </div>
      </div>

      <footer className="scrub">
        <button className="btn warm play" onClick={() => (i >= frames.length - 1 ? (setI(0), setPlaying(true)) : setPlaying((p) => !p))}>
          {playing ? 'Pause' : i >= frames.length - 1 ? 'Play again' : 'Play'}
        </button>
        <ol className="ticks">
          {frames.map((fr, n) => (
            <li key={n} className={n === i ? 'now' : n < i ? 'past' : ''}>
              <button onClick={() => go(n)} aria-label={`${fr.clock}: ${fr.title}`} aria-current={n === i ? 'step' : undefined}>
                <i />
                {(n === 0 || n === frames.length - 1 || n === i) && <span>{fr.clock}</span>}
              </button>
            </li>
          ))}
        </ol>
        <span className="faint">Arrow keys step, space pauses</span>
      </footer>
    </div>
  );
}

function MiniPhone({ p }: { p: Phone }) {
  return (
    <div className={`mini-phone ${p.kind}`}>
      <div className="mp-who">{p.who}'s phone</div>
      <div className="mp-card">
        {p.kind === 'runs' && <div className="mp-kicker">Best run for you now</div>}
        {p.kind === 'redirect' && <div className="mp-kicker">Suggestion from Razai</div>}
        <div className="mp-title">
          <b>{p.title}</b>
          {p.score !== undefined && <span className="mp-ring" style={{ ['--p' as string]: `${p.score}%` }}><i>{p.score}</i></span>}
        </div>
        {p.lines.length > 0 && (
          <ul>
            {p.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}
        {p.button && <span className="mp-btn">{p.button}</span>}
      </div>
    </div>
  );
}
