/**
 * The custody chain has to catch any edit to any field of any step, a step removed, a step from another bundle,
 * and a bundle record that no longer agrees with its steps. One case for each, built from honest chains.
 */
import { describe, expect, it } from 'vitest';
import { CUSTODY_STEPS, sealOf, verifyCustody } from '../src/custody.js';
import type { Bundle, BundleState, LedgerEvent } from '../src/types.js';

type Step = Pick<LedgerEvent, 'type' | 'actor' | 'shelterId' | 'detail'>;

/** Seal a list of steps the way the ledger does, and return the chain plus the bundle it ends at. */
function chain(steps: Step[], bundleId = 'B-7KQ2') {
  let prev = '';
  const events: LedgerEvent[] = steps.map((s, i) => {
    const e: LedgerEvent = {
      id: `e${i}`, driveId: 'd', at: new Date(Date.UTC(2026, 11, 18, 15, 30 + i)).toISOString(), bundleId, item: 'BLANKET', qty: 10, ...s,
    };
    e.prev = prev;
    e.seal = sealOf(prev, e);
    prev = e.seal;
    return e;
  });
  return { events, seal: prev };
}

const LOG: Step = { type: 'BUNDLE_LOGGED', actor: 'coordinator' };
const CLAIM = (shelterId = 'S-SKK', actor = 'V1'): Step => ({ type: 'CLAIMED', actor, shelterId });
const PICK: Step = { type: 'PICKED_UP', actor: 'V1', shelterId: 'S-SKK' };
const HAND: Step = { type: 'HANDED_OVER', actor: 'V1', shelterId: 'S-SKK' };
const VERIFY: Step = { type: 'VERIFIED', actor: 'V1', shelterId: 'S-SKK' };
const RELEASE: Step = { type: 'RELEASED', actor: 'V1', shelterId: 'S-SKK' };
const EXPIRE: Step = { type: 'HOLD_EXPIRED', actor: 'system', shelterId: 'S-SKK' };
const REROUTE: Step = { type: 'REDIRECT_ACCEPTED', actor: 'V1', shelterId: 'S-NZM' };

/** Real paths a bundle takes through a night, with where each one ends. */
const PATHS: [string, Step[], BundleState, string | undefined][] = [
  ['logged', [LOG], 'AVAILABLE', undefined],
  ['claimed', [LOG, CLAIM()], 'RESERVED', 'S-SKK'],
  ['claimed then released', [LOG, CLAIM(), RELEASE], 'AVAILABLE', undefined],
  ['claimed then expired', [LOG, CLAIM(), EXPIRE], 'AVAILABLE', undefined],
  ['picked up', [LOG, CLAIM(), PICK], 'IN_TRANSIT', 'S-SKK'],
  ['verified by code', [LOG, CLAIM(), PICK, VERIFY], 'VERIFIED', 'S-SKK'],
  ['handed over', [LOG, CLAIM(), PICK, HAND], 'HANDED_OVER', 'S-SKK'],
  ['handed over then confirmed', [LOG, CLAIM(), PICK, HAND, VERIFY], 'VERIFIED', 'S-SKK'],
  ['re-routed on the way', [LOG, CLAIM(), PICK, REROUTE], 'IN_TRANSIT', 'S-NZM'],
  ['re-routed then verified', [LOG, CLAIM(), PICK, REROUTE, { ...VERIFY, shelterId: 'S-NZM' }], 'VERIFIED', 'S-NZM'],
  ['re-routed before pickup', [LOG, CLAIM(), REROUTE], 'RESERVED', 'S-NZM'],
  ['expired, claimed by another, verified', [LOG, CLAIM(), EXPIRE, CLAIM('S-AIIMS', 'V2'), { ...PICK, actor: 'V2', shelterId: 'S-AIIMS' }, { ...VERIFY, actor: 'V2', shelterId: 'S-AIIMS' }], 'VERIFIED', 'S-AIIMS'],
  ['released twice then delivered', [LOG, CLAIM(), RELEASE, CLAIM('S-NZM'), RELEASE, CLAIM(), PICK, VERIFY], 'VERIFIED', 'S-SKK'],
];

const bundleFor = (state: BundleState, shelterId: string | undefined, seal: string, over: Partial<Bundle> = {}) =>
  ({ id: 'B-7KQ2', state, shelterId, item: 'BLANKET' as const, qty: 10, seal, ...over });

describe('honest chains check out', () => {
  it.each(PATHS)('%s', (_name, steps, state, shelterId) => {
    const { events, seal } = chain(steps);
    const check = verifyCustody(bundleFor(state, shelterId, seal), events);
    expect(check).toMatchObject({ intact: true, steps: steps.length, seal: seal.slice(0, 12) });
  });
  it.each(PATHS)('%s, read back in any order', (_name, steps, state, shelterId) => {
    const { events, seal } = chain(steps);
    expect(verifyCustody(bundleFor(state, shelterId, seal), [...events].reverse()).intact).toBe(true);
  });
  it.each(PATHS)('%s, with a need change for the same bundle mixed in (not custody, not sealed)', (_name, steps, state, shelterId) => {
    const { events, seal } = chain(steps);
    const noise: LedgerEvent = { id: 'x', driveId: 'd', type: 'REDIRECT_SUGGESTED', at: events[0]!.at, actor: 'system', bundleId: 'B-7KQ2' };
    expect(verifyCustody(bundleFor(state, shelterId, seal), [...events, noise]).intact).toBe(true);
  });
});

describe('an edit to any field of any step is caught at that step', () => {
  const full = PATHS.find(([n]) => n === 'handed over then confirmed')![1];
  const edits: [string, (e: LedgerEvent) => void][] = [
    ['time', (e) => { e.at = '2026-12-18T23:59:00.000Z'; }],
    ['type', (e) => { e.type = e.type === 'CLAIMED' ? 'RELEASED' : 'CLAIMED'; }],
    ['actor', (e) => { e.actor = 'someone-else'; }],
    ['shelter', (e) => { e.shelterId = 'S-ELSEWHERE'; }],
    ['item', (e) => { e.item = 'THERMAL'; }],
    ['size', (e) => { e.qty = 9; }],
    ['detail', (e) => { e.detail = 'added later'; }],
    ['previous seal', (e) => { e.prev = 'f'.repeat(64); }],
    ['own seal', (e) => { e.seal = '0'.repeat(64); }],
  ];
  const cases = full.flatMap((s, i) => edits.map(([field, edit]) => [s.type, i, field, edit] as const));
  it.each(cases)('the %s step (#%i): %s changed', (type, i, field, edit) => {
    const { events, seal } = chain(full);
    const tampered = events.map((e) => ({ ...e }));
    edit(tampered[i]!);
    const check = verifyCustody(bundleFor('VERIFIED', 'S-SKK', seal), tampered);
    expect(check.intact).toBe(false);
    // A changed body is named at its own step; a changed link breaks the chain where it stops connecting.
    if (field !== 'previous seal' && field !== 'own seal') {
      expect(check.problem).toBe(`the ${tampered[i]!.type.toLowerCase().replace(/_/g, ' ')} step was changed after it was sealed`);
      if (field !== 'type') expect(tampered[i]!.type).toBe(type);
      expect(check.brokenAt).toBe(tampered[i]!.at);
      expect(check.steps).toBe(i);
    }
  });
});

describe('steps removed, added or swapped', () => {
  const full = PATHS.find(([n]) => n === 'verified by code')![1];
  it.each([0, 1, 2, 3])('removing step %i is caught', (i) => {
    const { events, seal } = chain(full);
    expect(verifyCustody(bundleFor('VERIFIED', 'S-SKK', seal), events.filter((_, j) => j !== i)).intact).toBe(false);
  });
  it.each([0, 1, 2, 3])('a copy of step %i claiming the same place is caught', (i) => {
    const { events, seal } = chain(full);
    const dup = { ...events[i]!, id: 'dup', actor: 'forger' };
    expect(verifyCustody(bundleFor('VERIFIED', 'S-SKK', seal), [...events, dup])).toMatchObject({ intact: false, problem: 'two steps claim the same place in the chain' });
  });
  it.each([1, 2, 3])('a re-sealed forged chain from step %i on still fails against the bundle\'s seal', (i) => {
    const { events, seal } = chain(full);
    const forged = chain([...full.slice(0, i), { ...full[i]!, actor: 'forger' }, ...full.slice(i + 1)]).events;
    expect(verifyCustody(bundleFor('VERIFIED', 'S-SKK', seal), forged)).toMatchObject({ intact: false, problem: "the bundle's seal doesn't match its last step" });
    expect(events).toHaveLength(full.length);
  });
  it('a step sealed for another bundle is caught', () => {
    const other = chain(full, 'B-OTHER');
    expect(verifyCustody(bundleFor('VERIFIED', 'S-SKK', other.seal), other.events)).toMatchObject({ intact: false, problem: 'a step from another bundle is in this chain' });
  });
  it.each([1, 2, 3])('%i sealed steps that hang off nothing are counted', (n) => {
    const { events, seal } = chain(full);
    const loose = Array.from({ length: n }, (_, k) => {
      const e = { ...events[1]!, id: `l${k}`, prev: `${k}`.repeat(64) };
      return { ...e, seal: sealOf(e.prev, e) };
    });
    expect(verifyCustody(bundleFor('VERIFIED', 'S-SKK', seal), [...events, ...loose])).toMatchObject({ intact: false, problem: `${n} sealed steps don't connect to the chain` });
  });
});

describe('the bundle record must agree with its steps', () => {
  const states: BundleState[] = ['AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'HANDED_OVER', 'VERIFIED'];
  const cases = PATHS.flatMap(([name, steps, state, shelterId]) => states.filter((s) => s !== state).map((wrong) => [`${name}: a bundle that says ${wrong} instead of ${state}`, steps, state, shelterId, wrong] as const));
  it.each(cases)('%s is caught', (_name, steps, state, shelterId, wrong) => {
    const { events, seal } = chain(steps);
    expect(verifyCustody(bundleFor(wrong, shelterId, seal), events)).toMatchObject({ intact: false, problem: `the bundle says ${wrong} but its steps end at ${state}` });
  });
  it.each(PATHS)('%s: a bundle pointed at a different shelter is caught', (_name, steps, state, shelterId) => {
    const { events, seal } = chain(steps);
    expect(verifyCustody(bundleFor(state, shelterId ? undefined : 'S-SKK', seal), events)).toMatchObject({ intact: false, problem: "the bundle's shelter doesn't match its steps" });
  });
  it.each([[{ qty: 9 }], [{ qty: 11 }], [{ item: 'THERMAL' as const }], [{ item: 'JACKET_CHILD' as const, qty: 1 }]])('a bundle resized or re-labelled to %o is caught', (over) => {
    const { events, seal } = chain([LOG, CLAIM()]);
    expect(verifyCustody(bundleFor('RESERVED', 'S-SKK', seal, over), events)).toMatchObject({ intact: false, problem: 'the bundle says a different item or size than when it was logged' });
  });
});

describe('seals', () => {
  it.each(CUSTODY_STEPS)('a %s step has a 64-character hex seal that changes with the previous seal', (type) => {
    const e = { type, at: '2026-12-18T15:30:00.000Z', actor: 'V1', bundleId: 'B-1', item: 'BLANKET' as const, qty: 10 };
    const a = sealOf('', e);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(sealOf('', e)).toBe(a);
    expect(sealOf(a, e)).not.toBe(a);
  });
  it('treats a missing field and a null field the same, and an empty string differently', () => {
    const base = { type: 'CLAIMED' as const, at: 'x', actor: 'V1' };
    expect(sealOf('', base)).toBe(sealOf('', { ...base, detail: undefined }));
    expect(sealOf('', base)).not.toBe(sealOf('', { ...base, detail: '' }));
  });
  it('a bundle logged before seals existed has nothing to check', () => {
    expect(verifyCustody({ id: 'B', state: 'AVAILABLE', item: 'BLANKET', qty: 1 }, [])).toEqual({ bundleId: 'B', steps: 0, intact: true, unsealed: true });
  });
  it('a bundle with a seal but no sealed steps is caught', () => {
    expect(verifyCustody({ id: 'B', state: 'AVAILABLE', item: 'BLANKET', qty: 1, seal: 'abc' }, []).intact).toBe(false);
  });
});
