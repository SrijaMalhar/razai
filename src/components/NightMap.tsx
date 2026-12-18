import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bundle, CollectionPoint, Need, RedirectSuggestion, Shelter, Volunteer } from '@razai/core/types';
import type { Priority } from '@razai/core/priority';
import { qtyLabel } from '../lib/format';
import './nightmap.css';

/**
 * The drive drawn as a quilt laid over North Delhi at night.
 * Shelters are quilt patches whose ring fills as items arrive (solid) and are on the way (stitched).
 * Every live run is a thread stitched from a collection desk to a shelter; it is dashed until the
 * shelter confirms, because nothing counts as delivered before that.
 * It is a diagram, not a street map: places sit where they are, roads are left out on purpose.
 */

/** The Yamuna through North Delhi, roughly, so people can find their bearings. Drawn wider than any drive. */
const YAMUNA: [number, number][] = [
  [28.75, 77.222], [28.725, 77.226], [28.705, 77.231], [28.69, 77.236], [28.675, 77.242], [28.66, 77.25],
  [28.645, 77.256], [28.625, 77.262], [28.6, 77.266], [28.57, 77.272],
];

type XY = { x: number; y: number };
type Place = { id: string; lat: number; lng: number };

/**
 * Where each place goes on a W x H canvas. Places keep their real compass layout, then get nudged apart
 * just enough that names never sit on top of each other (desks and shelters in Old Delhi are a few
 * hundred metres apart). The river is moved with them so every shelter stays on its own bank.
 */
export function layout(places: Place[], W: number, H: number, minGap = 190) {
  const lats = places.map((p) => p.lat);
  const lngs = places.map((p) => p.lng);
  const k = Math.cos(((Math.min(...lats) + Math.max(...lats)) / 2) * (Math.PI / 180));
  const minX = Math.min(...lngs) * k, maxX = Math.max(...lngs) * k;
  const minY = -Math.max(...lats), maxY = -Math.min(...lats);
  const spanX = Math.max(maxX - minX, 0.005), spanY = Math.max(maxY - minY, 0.005);
  const padX = Math.min(170, W * 0.18), padTop = 70, padBottom = 60;
  const scale = Math.min((W - 2 * padX) / spanX, (H - padTop - padBottom) / spanY);
  const ox = (W - spanX * scale) / 2, oy = padTop + (H - padTop - padBottom - spanY * scale) / 2;
  const project = (lat: number, lng: number): XY => ({ x: ox + (lng * k - minX) * scale, y: oy + (-lat - minY) * scale });

  const home = places.map((p) => project(p.lat, p.lng));
  const pos = home.map((h) => ({ ...h }));
  const gap = Math.min(minGap, Math.max(110, Math.min(W, H) / 3.6));
  for (let iter = 0; iter < 240; iter++) {
    pos.forEach((a, i) => {
      pos.slice(i + 1).forEach((b) => {
        let dx = b.x - a.x, dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        if (d < 0.01) { dx = 1; dy = 0.3; d = Math.hypot(dx, dy); }
        if (d < gap) {
          const push = (gap - d) / 2;
          a.x -= (dx / d) * push; a.y -= (dy / d) * push;
          b.x += (dx / d) * push; b.y += (dy / d) * push;
        }
      });
    });
    pos.forEach((a, i) => {
      const h = home[i]!;
      a.x += (h.x - a.x) * 0.03;
      a.y += (h.y - a.y) * 0.03;
      a.x = Math.min(W - padX * 0.6, Math.max(padX * 0.6, a.x));
      a.y = Math.min(H - padBottom * 0.8, Math.max(padTop * 0.8, a.y));
    });
  }
  const at = new Map(places.map((p, i) => [p.id, pos[i]]));

  // The river, moved east as far as needed to keep every place that is west of it on the west bank.
  const riverXAt = (lat: number) => {
    for (let i = 1; i < YAMUNA.length; i++) {
      const [la0, ln0] = YAMUNA[i - 1]!, [la1, ln1] = YAMUNA[i]!;
      if (lat <= la0 && lat >= la1) return ln0 + ((lat - la0) / (la1 - la0)) * (ln1 - ln0);
    }
    return YAMUNA[YAMUNA.length - 1]![1];
  };
  let shift = 0;
  places.forEach((p, i) => {
    if (p.lng < riverXAt(p.lat)) {
      const riverX = project(p.lat, riverXAt(p.lat)).x;
      shift = Math.max(shift, pos[i]!.x + 70 - riverX);
    }
  });
  const river = YAMUNA.map(([la, ln]) => {
    const q = project(la, ln);
    return { x: q.x + shift, y: q.y };
  });
  return { at, river };
}

/** A gentle arc from a to b, bowed to one side so threads to the same place don't overlap. */
function arc(a: XY, b: XY, bow = 0.18) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const dx = b.x - a.x, dy = b.y - a.y;
  const c = { x: mx - dy * bow, y: my + dx * bow };
  const at = (t: number): XY => ({
    x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
    y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y,
  });
  return { d: `M${a.x.toFixed(1)},${a.y.toFixed(1)} Q${c.x.toFixed(1)},${c.y.toFixed(1)} ${b.x.toFixed(1)},${b.y.toFixed(1)}`, at };
}

/** How far along their ride someone is: from pickup to the expected arrival (expectedBy includes 20 spare minutes). */
function rideProgress(b: Bundle, now: number) {
  if (!b.pickedUpAt) return 0.06;
  const start = Date.parse(b.pickedUpAt);
  const end = b.expectedBy ? Date.parse(b.expectedBy) - 20 * 60_000 : start + 12 * 60_000;
  return Math.min(0.9, Math.max(0.12, (now - start) / Math.max(60_000, end - start)));
}

interface Patch {
  shelter: Shelter;
  xy: XY;
  requested: number;
  received: number;
  pledged: number;
  missing: number;
  top?: Priority;
  stale: boolean;
}

export interface NightMapProps {
  shelters: Shelter[];
  points: CollectionPoint[];
  bundles: Bundle[];
  needs: Need[];
  priorities: Priority[];
  volunteers?: Volunteer[];
  suggestions?: RedirectSuggestion[];
  now: string;
  /** Shelter to ring, e.g. the one being talked about in a replay. */
  focus?: string;
  onSelectShelter?: (id: string) => void;
  /** How far along their thread a rider is drawn, 0 to 1. Defaults to the time since pickup over the ride estimate. */
  rideProgress?: (b: Bundle) => number;
}

export function NightMap(props: NightMapProps) {
  const { shelters, points, bundles, needs, priorities, volunteers = [], suggestions = [], focus } = props;
  const now = Date.parse(props.now);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ W: 1000, H: 660 });
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => {
      if (!e) return;
      const { width, height } = e.contentRect;
      if (width > 50 && height > 50) setSize({ W: Math.round(width), H: Math.round(height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // On a phone the map is narrow: lay it out on a wider canvas and scale it down, so places never overlap.
  const VW = 600;
  const compact = size.W < VW;
  const W = compact ? VW : size.W;
  const H = compact ? Math.round((size.H * VW) / size.W) : size.H;
  const placeKey = [...shelters, ...points].map((p) => `${p.id}:${p.lat},${p.lng}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const { at, river } = useMemo(() => layout([...shelters, ...points], W, H), [placeKey, W, H]);
  const name = (id?: string) => volunteers.find((v) => v.id === id)?.name ?? 'A volunteer';

  const patches: Patch[] = shelters.map((s) => {
    const ns = needs.filter((n) => n.shelterId === s.id);
    const ps = priorities.filter((p) => p.shelterId === s.id).sort((a, b) => b.score - a.score);
    const requested = ns.reduce((t, n) => t + n.requested, 0);
    const received = ns.reduce((t, n) => t + n.received, 0);
    const pledged = ns.reduce((t, n) => t + n.pledged, 0);
    return {
      shelter: s,
      xy: at.get(s.id)!,
      requested,
      received,
      pledged,
      missing: ns.reduce((t, n) => t + Math.max(0, n.remaining), 0),
      top: ps.find((p) => p.score > 0),
      stale: ps.some((p) => p.status === 'NEEDS_RECONFIRMATION'),
    };
  });
  const patchById = new Map(patches.map((p) => [p.shelter.id, p]));
  const pointXY = new Map(points.map((p) => [p.id, at.get(p.id)!]));

  // One thread per desk, shelter and stage, so ten bundles on the same road read as one thicker thread.
  type Thread = { key: string; from: XY; to: XY; state: Bundle['state']; qty: number; bundles: Bundle[] };
  const threads = new Map<string, Thread>();
  for (const b of bundles) {
    if (!b.shelterId || !['RESERVED', 'IN_TRANSIT', 'HANDED_OVER', 'VERIFIED'].includes(b.state)) continue;
    const from = pointXY.get(b.pointId), to = patchById.get(b.shelterId)?.xy;
    if (!from || !to) continue;
    const key = `${b.pointId}|${b.shelterId}|${b.state}`;
    const t = threads.get(key) ?? { key, from, to, state: b.state, qty: 0, bundles: [] };
    t.qty += b.qty;
    t.bundles.push(b);
    threads.set(key, t);
  }
  const riders = bundles.filter((b) => b.state === 'IN_TRANSIT' && b.shelterId && pointXY.has(b.pointId) && patchById.has(b.shelterId));
  const open = suggestions.filter((s) => s.status === 'OPEN' && patchById.has(s.fromShelterId) && patchById.has(s.toShelterId));
  const riverD = river.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const riverLabel = river.find((p) => p.y > H * 0.2 && p.y < H * 0.85 && p.x > 20 && p.x < W - 20);

  const summary = `${patches.filter((p) => p.missing > 0).length} shelters still waiting, ${riders.length} riders on the road, ${open.length} re-route suggestions open.`;

  return (
    <div className="nightmap-box" ref={box}>
    <svg className={`nightmap ${compact ? 'compact' : ''}`} width={size.W} height={size.H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Night map. ${summary}`} preserveAspectRatio="xMidYMid meet">
      <defs>
        <pattern id="nm-quilt" width="46" height="46" patternUnits="userSpaceOnUse">
          <path d="M0 23H46M23 0V46" stroke="#22305a" strokeWidth="1" strokeDasharray="3 4" />
        </pattern>
        <pattern id="nm-frost" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="7" stroke="#cfddeb" strokeWidth="1.3" />
        </pattern>
        <radialGradient id="nm-cold" r=".5">
          <stop offset="0" stopColor="#d0525a" stopOpacity=".5" />
          <stop offset="1" stopColor="#d0525a" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="nm-warm" r=".5">
          <stop offset="0" stopColor="#e6a93a" stopOpacity=".3" />
          <stop offset="1" stopColor="#e6a93a" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width={W} height={H} fill="url(#nm-quilt)" />

      <path d={riverD} className="nm-river" />
      <path d={riverD} className="nm-river-edge" />
      {riverLabel && (
        <text x={riverLabel.x} y={riverLabel.y} className="nm-river-name" textAnchor="middle" transform={`rotate(-72 ${riverLabel.x} ${riverLabel.y})`}>Yamuna</text>
      )}

      {/* Cold halos: the more a shelter is missing tonight, the wider the red. */}
      {patches.map((p) =>
        p.top && !p.stale ? (
          <circle
            key={`h-${p.shelter.id}`}
            cx={p.xy.x}
            cy={p.xy.y}
            r={40 + p.top.score * 0.9}
            fill={p.top.level === 'HIGH' ? 'url(#nm-cold)' : 'url(#nm-warm)'}
            className="nm-halo"
          />
        ) : null,
      )}

      {/* Re-route suggestions waiting on a volunteer's yes. */}
      {[...new Set(open.map((s) => `${s.fromShelterId}>${s.toShelterId}`))].map((pair) => {
        const group = open.filter((s) => `${s.fromShelterId}>${s.toShelterId}` === pair);
        const first = group[0]!;
        const a = patchById.get(first.fromShelterId)!.xy, b = patchById.get(first.toShelterId)!.xy;
        const { d, at } = arc(a, b, -0.25);
        const mid = at(0.5);
        const who = group.map((s) => name(s.volunteerId));
        return (
          <g key={`s-${pair}`} className="nm-suggest">
            <path d={d} />
            <text x={mid.x} y={mid.y - 8} textAnchor="middle">suggested to {who.length > 1 ? `${who.slice(0, -1).join(', ')} and ${who.at(-1)}` : who[0]}</text>
          </g>
        );
      })}

      {[...threads.values()].map((t) => {
        const { d } = arc(t.from, t.to);
        return (
          <path key={t.key} d={d} className={`nm-thread ${t.state.toLowerCase()}`} strokeWidth={Math.min(6, 2 + t.qty / 10)}>
            <title>{`${t.bundles.length} bundle${t.bundles.length > 1 ? 's' : ''}, ${t.qty} items, ${t.state.toLowerCase().replace('_', ' ')}`}</title>
          </path>
        );
      })}

      {points.map((p) => {
        const xy = pointXY.get(p.id)!;
        const ready = bundles.filter((b) => b.pointId === p.id && b.state === 'AVAILABLE').reduce((t, b) => t + b.qty, 0);
        return (
          <g key={p.id} className="nm-desk" transform={`translate(${xy.x} ${xy.y})`}>
            <title>{`${p.name}: ${ready} items ready to go`}</title>
            <rect x="-14" y="-14" width="28" height="28" rx="6" />
            <path d="M-8 -6h16M-8 0h16M-8 6h16" />
            <text y="30" textAnchor="middle" className="nm-desk-name">{p.name.split(',')[0]}</text>
            <text y="44" textAnchor="middle" className="nm-sub">{ready} ready</text>
          </g>
        );
      })}

      {patches.map((p) => {
        const R = 24;
        const C = 2 * Math.PI * R;
        const base = Math.max(p.requested, 1);
        const got = Math.min(1, p.received / base), coming = Math.min(1 - got, p.pledged / base);
        const met = p.missing === 0 && p.requested > 0 && !p.top;
        const level = p.stale ? 'stale' : met ? 'met' : (p.top?.level.toLowerCase() ?? 'low');
        const sub = p.stale
          ? `not confirmed for ${Math.floor(p.top?.hoursSinceConfirmed ?? 0)} h`
          : met
            ? 'everything asked for has arrived'
            : `${p.missing} missing${p.pledged ? `, ${p.pledged} on the way` : ''}`;
        // Put the name on the side away from the nearest neighbour, so labels don't land on other places.
        const others = [...patches.filter((o) => o !== p).map((o) => o.xy), ...pointXY.values()];
        const near = others.sort((a, b) => Math.hypot(a.x - p.xy.x, a.y - p.xy.y) - Math.hypot(b.x - p.xy.x, b.y - p.xy.y))[0];
        const left = p.xy.x > W - 190 || (near !== undefined && near.x > p.xy.x && Math.abs(near.y - p.xy.y) < 60 && p.xy.x > 200);
        return (
          <g
            key={p.shelter.id}
            className={`nm-patch ${level} ${focus === p.shelter.id ? 'focus' : ''}`}
            transform={`translate(${p.xy.x} ${p.xy.y})`}
            onClick={() => props.onSelectShelter?.(p.shelter.id)}
            tabIndex={props.onSelectShelter ? 0 : undefined}
            onKeyDown={(e) => e.key === 'Enter' && props.onSelectShelter?.(p.shelter.id)}
          >
            <title>{`${p.shelter.name}: ${sub}`}</title>
            {p.stale && <circle r={R + 12} fill="url(#nm-frost)" opacity=".55" />}
            <circle r={R + 7} className="nm-patch-bg" />
            <circle r={R} className="nm-track" />
            {got > 0 && <circle r={R} className="nm-got" strokeDasharray={`${got * C} ${C}`} transform="rotate(-90)" />}
            {coming > 0 && (
              <circle r={R} className="nm-coming" strokeDasharray={`0 ${got * C} ${coming * C} ${C}`} transform="rotate(-90)" />
            )}
            {!got && !coming && level === 'high' && <circle r={R} className="nm-empty-high" />}
            <text y="6" textAnchor="middle" className="nm-score">{met ? '✓' : (p.top?.score ?? '–')}</text>
            <text x={left ? -(R + 14) : R + 14} y="-3" textAnchor={left ? 'end' : 'start'} className="nm-name">
              {p.shelter.name.replace(/ shelter$/, '').replace(/ women's shelter$/, '')}
            </text>
            <text x={left ? -(R + 14) : R + 14} y="14" textAnchor={left ? 'end' : 'start'} className="nm-sub">{sub}</text>
          </g>
        );
      })}

      {riders.map((b, i) => {
        const { at: along } = arc(pointXY.get(b.pointId)!, patchById.get(b.shelterId!)!.xy);
        // Two riders on the same road at the same moment would sit on one dot: spread them out a little.
        const ahead = riders.slice(0, i).filter((o) => o.pointId === b.pointId && o.shelterId === b.shelterId).length;
        const p = along(Math.max(0.1, (props.rideProgress ?? ((x: Bundle) => rideProgress(x, now)))(b) - ahead * 0.22));
        return (
          <g key={`r-${b.id}`} className="nm-rider" transform={`translate(${p.x} ${p.y})`}>
            <circle r="13" className="nm-rider-glow" />
            <circle r="6.5" className="nm-rider-dot" />
            <g transform={`translate(${ahead % 2 ? 12 : -10 - name(b.holderId).length * 7.6} ${ahead % 2 ? -8 : -36})`}>
              <title>{`${name(b.holderId)} is carrying ${qtyLabel(b.item, b.qty)}`}</title>
              <rect width={18 + name(b.holderId).length * 7.6} height="24" rx="12" />
              <text x="9" y="16.5" className="nm-who">{name(b.holderId)}</text>
            </g>
          </g>
        );
      })}
    </svg>
    </div>
  );
}
