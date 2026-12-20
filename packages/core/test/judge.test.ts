import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JUDGE_ROLES, isDemoDrive, isJudgeRole, judgeAccount, judgeEmail, judgeGate } from '../src/judge.js';
import { DEMO } from '../src/seed.js';
import type { Shelter } from '../src/types.js';
import { freshLedger } from './fixture.js';
import { localClients } from '../src/table.js';

const shelter = (id: string, occupancy: number, seeded = true): Shelter => ({
  id, driveId: 'd', name: `Shelter ${id}`, area: 'North', lat: 28.6, lng: 77.2, capacity: 100, occupancy, hasChildren: false, hasElderly: false, seeded,
});

describe('judge pass accounts', () => {
  it('knows its three roles and nothing else', () => {
    expect(JUDGE_ROLES).toEqual(['coordinator', 'volunteer', 'caretaker']);
    for (const r of JUDGE_ROLES) expect(isJudgeRole(r)).toBe(true);
    for (const bad of ['admin', 'Coordinator', '', undefined, 3, 'constructor', '__proto__']) expect(isJudgeRole(bad)).toBe(false);
  });

  it('gives every role its own example.com address, marked as a demo account', () => {
    const shelters = [shelter('A', 10)];
    const emails = JUDGE_ROLES.map((r) => judgeAccount(r, shelters));
    expect(new Set(emails.map((a) => a.email)).size).toBe(3);
    for (const a of emails) {
      expect(a.email).toMatch(/^razai-judge\+[a-z]+@example\.com$/);
      expect(a.profile.demo).toBe(true);
    }
    for (const r of JUDGE_ROLES) expect(judgeAccount(r, shelters).email).toBe(judgeEmail(r));
    expect(judgeAccount('coordinator', shelters).profile).toEqual({ role: 'coordinator', name: 'Guest coordinator', demo: true });
    expect(judgeAccount('volunteer', shelters).profile).toEqual({ role: 'volunteer', name: 'Guest volunteer', demo: true });
  });

  it('makes the caretaker speak for the busiest demo shelter', () => {
    const a = judgeAccount('caretaker', [shelter('A', 10), shelter('B', 80), shelter('C', 80), shelter('D', 99, false)]);
    expect(a.profile).toMatchObject({ role: 'caretaker', shelterId: 'B', name: 'Guest caretaker, Shelter B', demo: true });
  });

  it('picks the demo drive\'s busiest shelter for the caretaker', () => {
    const shelters = DEMO.shelters.map((s) => ({ ...s, driveId: 'd', seeded: true }));
    const busiest = [...DEMO.shelters].sort((a, b) => b.occupancy - a.occupancy)[0]!;
    expect(judgeAccount('caretaker', shelters).profile.shelterId).toBe(busiest.id);
  });

  it('refuses a caretaker when there is no demo shelter', () => {
    expect(() => judgeAccount('caretaker', [])).toThrow(/no shelters/);
    expect(() => judgeAccount('caretaker', [shelter('R', 50, false)])).toThrow(/no shelters/);
  });
});

describe('telling the demo drive from a real one', () => {
  it('is the demo only when every shelter came from the seed', () => {
    expect(isDemoDrive([shelter('A', 1), shelter('B', 2)])).toBe(true);
    expect(isDemoDrive([shelter('A', 1), shelter('R', 2, false)])).toBe(false);
    expect(isDemoDrive([shelter('R', 2, false)])).toBe(false);
    // An empty drive (just wiped, nothing seeded yet) is not the demo either.
    expect(isDemoDrive([])).toBe(false);
  });
});

describe('the judge gate', () => {
  let env: Awaited<ReturnType<typeof freshLedger>>;
  const { doc } = localClients();
  beforeAll(async () => {
    env = await freshLedger();
  });
  afterAll(() => env.cleanup());

  it('lets a set number through each minute, then starts again', async () => {
    const t = Date.parse('2026-12-20T10:00:05Z');
    for (let i = 0; i < 3; i++) await judgeGate(doc, env.table, { now: new Date(t + i * 1000), perMinute: 3 });
    await expect(judgeGate(doc, env.table, { now: new Date(t + 10_000), perMinute: 3 })).rejects.toMatchObject({ code: 'BUSY_RETRY' });
    await judgeGate(doc, env.table, { now: new Date(t + 60_000), perMinute: 3 });
  });

  it('holds when many visitors arrive at once', async () => {
    const now = new Date('2026-12-20T11:00:00Z');
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => judgeGate(doc, env.table, { now, perMinute: 5 })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
  });
});
