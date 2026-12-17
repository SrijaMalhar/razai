import { describe, expect, it } from 'vitest';
import { clearLast, lastSeenKey, loadLast, saveLast } from './lastSeen';

function fakeStorage() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

describe('last seen screens', () => {
  it('gives back what was saved, with when', () => {
    const s = fakeStorage();
    const key = lastSeenKey('aws', 'u1', 'myRuns');
    saveLast(key, { options: [1, 2] }, new Date('2026-12-17T16:12:00Z'), s);
    expect(loadLast(key, s)).toEqual({ value: { options: [1, 2] }, savedAt: '2026-12-17T16:12:00.000Z' });
  });

  it('keeps each person separate', () => {
    const s = fakeStorage();
    saveLast(lastSeenKey('aws', 'u1', 'myRuns'), 'ravi', undefined, s);
    expect(loadLast(lastSeenKey('aws', 'u2', 'myRuns'), s)).toBeUndefined();
  });

  it('ignores anything it cannot read', () => {
    const s = fakeStorage();
    s.setItem('razai.last.aws.u1.myRuns', '{not json');
    s.setItem('razai.last.aws.u1.me', '{"value":1}');
    expect(loadLast('razai.last.aws.u1.myRuns', s)).toBeUndefined();
    expect(loadLast('razai.last.aws.u1.me', s)).toBeUndefined();
  });

  it('skips a screen too big to keep', () => {
    const s = fakeStorage();
    saveLast('razai.last.aws.u1.dashboard', 'x'.repeat(300_000), undefined, s);
    expect(s.length).toBe(0);
  });

  it('sign out clears saved screens but not saved pickups', () => {
    const s = fakeStorage();
    saveLast(lastSeenKey('aws', 'u1', 'myRuns'), 1, undefined, s);
    saveLast(lastSeenKey('aws', 'u1', 'me'), 2, undefined, s);
    s.setItem('razai.outbox.aws.u1', '[]');
    clearLast(s);
    expect([...s.m.keys()]).toEqual(['razai.outbox.aws.u1']);
  });
});
