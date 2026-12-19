/**
 * A real drive, described in one small file the team keeps on their own machine (pilot.local.json, never committed).
 * Everything here is checked before anything is written, so a typo in a coordinate or a caretaker pointed at a shelter
 * that isn't listed stops the setup with a plain message instead of leaving half a drive behind.
 *
 * Nothing in it is about the people staying in the shelters: places, counts and the team's own accounts only.
 */
import { ITEMS, type Item, type Role } from './types.js';

export interface PilotPlan {
  points: { id: string; name: string; lat: number; lng: number }[];
  shelters: {
    id: string;
    name: string;
    area: string;
    lat: number;
    lng: number;
    capacity: number;
    occupancy: number;
    hasChildren?: boolean;
    hasElderly?: boolean;
    /** What the caretaker asked for, by item. */
    needs?: Partial<Record<Item, number>>;
  }[];
  /** The team. Email is optional: without one, the account gets a razai-pilot+...@example.com sign-in. */
  people: { name: string; role: Role; email?: string; shelterId?: string }[];
}

const ID = /^[A-Z][A-Z0-9-]{1,23}$/;

/** Every problem with the plan, in words. Empty means it is safe to write. */
export function checkPilotPlan(raw: unknown): string[] {
  const out: string[] = [];
  const plan = raw as Partial<PilotPlan> | null;
  if (!plan || typeof plan !== 'object') return ['The file is not a JSON object'];
  const points = Array.isArray(plan.points) ? plan.points : [];
  const shelters = Array.isArray(plan.shelters) ? plan.shelters : [];
  const people = Array.isArray(plan.people) ? plan.people : [];
  if (!points.length) out.push('List at least one collection point');
  if (!shelters.length) out.push('List at least one shelter');
  if (!people.some((p) => p?.role === 'coordinator')) out.push('List at least one coordinator');

  const ids = new Set<string>();
  const place = (kind: string, p: { id?: unknown; name?: unknown; lat?: unknown; lng?: unknown }) => {
    const label = typeof p?.id === 'string' ? p.id : `a ${kind}`;
    if (typeof p?.id !== 'string' || !ID.test(p.id)) out.push(`${label}: the id must be capitals, digits and dashes, like ${kind === 'shelter' ? 'S-ROHINI' : 'P-COLLEGE'}`);
    else if (ids.has(p.id)) out.push(`${p.id} is used twice`);
    else ids.add(p.id);
    if (typeof p?.name !== 'string' || !p.name.trim() || p.name.length > 60) out.push(`${label}: give it a name of up to 60 characters`);
    if (typeof p?.lat !== 'number' || p.lat < 6 || p.lat > 37) out.push(`${label}: lat must be a number in India (6 to 37)`);
    if (typeof p?.lng !== 'number' || p.lng < 68 || p.lng > 98) out.push(`${label}: lng must be a number in India (68 to 98)`);
  };
  for (const p of points) place('point', p);
  for (const s of shelters) {
    place('shelter', s);
    const label = typeof s?.id === 'string' ? s.id : 'a shelter';
    if (typeof s?.area !== 'string' || !s.area.trim()) out.push(`${label}: give its area`);
    if (!Number.isInteger(s?.capacity) || s.capacity < 1 || s.capacity > 2000) out.push(`${label}: capacity must be a whole number from 1 to 2000`);
    if (!Number.isInteger(s?.occupancy) || s.occupancy < 0 || s.occupancy > 2000) out.push(`${label}: occupancy must be a whole number from 0 to 2000`);
    for (const [item, n] of Object.entries(s?.needs ?? {})) {
      if (!(ITEMS as readonly string[]).includes(item)) out.push(`${label}: unknown item ${item} (use ${ITEMS.join(', ')})`);
      else if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 5000) out.push(`${label}: ${item} must be a whole number from 0 to 5000`);
    }
  }
  const shelterIds = new Set<unknown>(shelters.map((s) => s?.id));
  const emails = new Set<string>();
  for (const [i, p] of people.entries()) {
    const label = typeof p?.name === 'string' && p.name.trim() ? p.name : `person ${i + 1}`;
    if (typeof p?.name !== 'string' || !p.name.trim() || p.name.length > 40) out.push(`${label}: give a name of up to 40 characters`);
    if (p?.role !== 'coordinator' && p?.role !== 'volunteer' && p?.role !== 'caretaker') out.push(`${label}: role must be coordinator, volunteer or caretaker`);
    if (p?.role === 'caretaker' && !shelterIds.has(p.shelterId)) out.push(`${label}: a caretaker needs the id of a shelter listed above`);
    if (p?.role !== 'caretaker' && p?.shelterId !== undefined) out.push(`${label}: only a caretaker belongs to a shelter`);
    if (p?.email !== undefined) {
      if (typeof p.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) out.push(`${label}: that email does not look right`);
      else if (emails.has(p.email.toLowerCase())) out.push(`${label}: ${p.email} is used twice`);
      else emails.add(p.email.toLowerCase());
    }
  }
  return out;
}

/** The sign-in for someone who didn't give an email: stable, so running setup again resets the same account. */
export function pilotSignIn(p: { name: string; role: Role; email?: string }, index: number): string {
  if (p.email) return p.email;
  const slug = p.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `person-${index + 1}`;
  return `razai-pilot+${p.role}-${slug}@example.com`;
}
