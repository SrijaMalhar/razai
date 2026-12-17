import { MapContainer, Marker, Polyline, TileLayer, Tooltip } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Bundle, CollectionPoint, Shelter } from '@razai/core/types';
import type { Priority } from '@razai/core/priority';

function icon(cls: string, label: string, size = 30) {
  return L.divIcon({
    className: '',
    html: `<div class="marker ${cls}" style="width:${size}px;height:${size}px">${label}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

export function MapView(props: {
  shelters: Shelter[];
  points: CollectionPoint[];
  bundles: Bundle[];
  priorities: Priority[];
}) {
  const { shelters, points, bundles, priorities } = props;
  const all = [...shelters, ...points];
  const center: [number, number] = all.length
    ? [all.reduce((s, x) => s + x.lat, 0) / all.length, all.reduce((s, x) => s + x.lng, 0) / all.length]
    : [28.66, 77.22];
  const byShelter = new Map<string, Priority[]>();
  for (const p of priorities) byShelter.set(p.shelterId, [...(byShelter.get(p.shelterId) ?? []), p]);
  const pointById = new Map(points.map((p) => [p.id, p]));
  const shelterById = new Map(shelters.map((s) => [s.id, s]));
  const active = bundles.filter((b) => (b.state === 'RESERVED' || b.state === 'IN_TRANSIT') && b.shelterId);

  return (
    <MapContainer center={center} zoom={13} style={{ height: '100%', width: '100%' }} scrollWheelZoom>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {active.map((b) => {
        const p = pointById.get(b.pointId);
        const s = shelterById.get(b.shelterId!);
        if (!p || !s) return null;
        return (
          <Polyline
            key={b.id}
            positions={[[p.lat, p.lng], [s.lat, s.lng]]}
            pathOptions={{ color: b.state === 'IN_TRANSIT' ? '#d98a1f' : '#2f6fae', weight: 4, dashArray: b.state === 'RESERVED' ? '6 8' : undefined }}
          />
        );
      })}
      {points.map((p) => {
        const stock = bundles.filter((b) => b.pointId === p.id && b.state === 'AVAILABLE').reduce((t, b) => t + b.qty, 0);
        return (
          <Marker key={p.id} position={[p.lat, p.lng]} icon={icon('point', String(stock), 34)}>
            <Tooltip direction="top">
              <b>{p.name}</b>
              <br />
              {stock} items ready to go
            </Tooltip>
          </Marker>
        );
      })}
      {shelters.map((s) => {
        const ps = byShelter.get(s.id) ?? [];
        const top = ps[0];
        const missing = ps.length > 0 && ps.some((p) => p.score > 0);
        const stale = ps.some((p) => p.status === 'NEEDS_RECONFIRMATION');
        const cls = ['shelter', stale ? 'stale' : '', !missing ? 'met' : top?.level.toLowerCase() ?? ''].join(' ');
        return (
          <Marker key={s.id} position={[s.lat, s.lng]} icon={icon(cls, top ? String(top.score) : '✓')}>
            <Tooltip direction="top">
              <b>{s.name}</b>
              <br />
              {stale ? 'Need not confirmed recently' : top ? `Priority ${top.score}: ${top.reasons[0] ?? ''}` : 'Nothing missing'}
            </Tooltip>
          </Marker>
        );
      })}
    </MapContainer>
  );
}
