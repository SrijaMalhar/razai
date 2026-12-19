/** The real-drive setup file is checked whole before anything is written to the live table. */
import { describe, expect, it } from 'vitest';
import { checkPilotPlan, pilotSignIn, type PilotPlan } from '../src/pilot.js';

const good = (): PilotPlan => ({
  points: [{ id: 'P-COLLEGE', name: 'College gate desk', lat: 28.61, lng: 77.21 }],
  shelters: [{ id: 'S-ROHINI', name: 'Rohini shelter', area: 'Rohini', lat: 28.7, lng: 77.1, capacity: 40, occupancy: 30, hasElderly: true, needs: { BLANKET: 20 } }],
  people: [
    { name: 'Malhar', role: 'coordinator' },
    { name: 'Asha', role: 'volunteer', email: 'asha@example.org' },
    { name: 'Caretaker', role: 'caretaker', shelterId: 'S-ROHINI' },
  ],
});

describe('a plan that is safe to write', () => {
  it('passes with nothing to fix', () => {
    expect(checkPilotPlan(good())).toEqual([]);
  });
  it.each([['P-1'], ['P-COLLEGE-GATE'], ['S2'], ['S-NORTH-2']])('accepts the id %s', (id) => {
    const plan = good();
    plan.points[0]!.id = id;
    expect(checkPilotPlan(plan)).toEqual([]);
  });
});

describe('plans that are stopped, and why', () => {
  const cases: [string, (p: PilotPlan) => void, string][] = [
    ['no desks', (p) => { p.points = []; }, 'List at least one collection point'],
    ['no shelters', (p) => { p.shelters = []; p.people = p.people.filter((x) => x.role !== 'caretaker'); }, 'List at least one shelter'],
    ['no coordinator', (p) => { p.people = p.people.filter((x) => x.role !== 'coordinator'); }, 'List at least one coordinator'],
    ['a lower-case id', (p) => { p.points[0]!.id = 'p-college'; }, 'the id must be capitals'],
    ['an id with spaces', (p) => { p.points[0]!.id = 'P COLLEGE'; }, 'the id must be capitals'],
    ['the same id twice', (p) => { p.points[0]!.id = 'S-ROHINI'; }, 'S-ROHINI is used twice'],
    ['a desk with no name', (p) => { p.points[0]!.name = ' '; }, 'give it a name'],
    ['a latitude outside India', (p) => { p.points[0]!.lat = 51.5; }, 'lat must be a number in India'],
    ['a longitude outside India', (p) => { p.shelters[0]!.lng = -0.12; }, 'lng must be a number in India'],
    ['lat and lng swapped', (p) => { p.shelters[0]!.lat = 77.1; p.shelters[0]!.lng = 28.7; }, 'lat must be a number in India'],
    ['a coordinate written as text', (p) => { (p.points[0] as { lat: unknown }).lat = '28.61'; }, 'lat must be a number'],
    ['a shelter with no area', (p) => { p.shelters[0]!.area = ''; }, 'give its area'],
    ['zero beds', (p) => { p.shelters[0]!.capacity = 0; }, 'capacity must be a whole number'],
    ['half a bed', (p) => { p.shelters[0]!.capacity = 40.5; }, 'capacity must be a whole number'],
    ['negative occupancy', (p) => { p.shelters[0]!.occupancy = -1; }, 'occupancy must be a whole number'],
    ['an unknown item', (p) => { (p.shelters[0]!.needs as Record<string, number>).SOCKS = 5; }, 'unknown item SOCKS'],
    ['a fractional need', (p) => { p.shelters[0]!.needs = { BLANKET: 2.5 }; }, 'BLANKET must be a whole number'],
    ['a need past 5000', (p) => { p.shelters[0]!.needs = { THERMAL: 6000 }; }, 'THERMAL must be a whole number'],
    ['an unknown role', (p) => { (p.people[1] as { role: string }).role = 'driver'; }, 'role must be coordinator, volunteer or caretaker'],
    ['a caretaker with no shelter', (p) => { delete p.people[2]!.shelterId; }, 'a caretaker needs the id of a shelter'],
    ['a caretaker for a shelter not listed', (p) => { p.people[2]!.shelterId = 'S-ELSEWHERE'; }, 'a caretaker needs the id of a shelter'],
    ['a volunteer tied to a shelter', (p) => { p.people[1]!.shelterId = 'S-ROHINI'; }, 'only a caretaker belongs to a shelter'],
    ['a person with no name', (p) => { p.people[1]!.name = ''; }, 'give a name'],
    ['a bad email', (p) => { p.people[1]!.email = 'asha at example'; }, 'that email does not look right'],
    ['the same email twice', (p) => { p.people[0]!.email = 'ASHA@example.org'; }, 'is used twice'],
  ];
  it.each(cases)('%s', (_name, edit, message) => {
    const plan = good();
    edit(plan);
    const problems = checkPilotPlan(plan);
    expect(problems.some((p) => p.includes(message)), problems.join(' | ')).toBe(true);
  });
  it.each([[null], ['text'], [42]])('a file that is not an object (%s)', (raw) => {
    expect(checkPilotPlan(raw)).toEqual(['The file is not a JSON object']);
  });
  it('lists every problem at once, not just the first', () => {
    const plan = good();
    plan.points[0]!.lat = 0;
    plan.shelters[0]!.capacity = 0;
    plan.people[2]!.shelterId = 'S-X';
    expect(checkPilotPlan(plan)).toHaveLength(3);
  });
});

describe('sign-ins for people without an email', () => {
  const rows: [string, 'coordinator' | 'volunteer' | 'caretaker', string][] = [
    ['Malhar', 'coordinator', 'razai-pilot+coordinator-malhar@example.com'],
    ['Asha Rani', 'volunteer', 'razai-pilot+volunteer-asha-rani@example.com'],
    ['  Ravi  K. ', 'volunteer', 'razai-pilot+volunteer-ravi-k@example.com'],
    ['Caretaker, Rohini', 'caretaker', 'razai-pilot+caretaker-caretaker-rohini@example.com'],
    ['राजू', 'volunteer', 'razai-pilot+volunteer-person-3@example.com'],
  ];
  it.each(rows)('%s (%s) signs in as %s', (name, role, email) => {
    expect(pilotSignIn({ name, role }, 2)).toBe(email);
  });
  it('uses the email when one is given', () => {
    expect(pilotSignIn({ name: 'Asha', role: 'volunteer', email: 'asha@example.org' }, 0)).toBe('asha@example.org');
  });
});
