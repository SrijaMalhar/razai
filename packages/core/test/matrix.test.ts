/**
 * Every action, from every bundle state, by every kind of account, against the real DynamoDB transactions.
 * Each case drives a fresh bundle to its starting state, tries the action through the same service the
 * Lambda runs, and checks three things: the outcome, the bundle's state afterwards, and that the drive
 * still balances and the bundle's chain of custody is still intact, whether the action went through or not.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshLedger, seed } from './fixture.js';
import { RazaiService, type Caller } from '../src/service.js';
import { RazaiError } from '../src/errors.js';
import { checkBalance } from '../src/balance.js';
import type { ForecastProvider } from '../src/forecast.js';
import type { BundleState, Role } from '../src/types.js';

const noForecasts: ForecastProvider = { get: async () => ({}), cached: () => ({}) };

type Actor = 'holder' | 'other volunteer' | 'coordinator' | 'caretaker here' | 'caretaker elsewhere';
type Op = 'claim' | 'release' | 'pickup' | 'verify' | 'handOver' | 'confirmReceived';
/** What should happen: the state the bundle ends in, or the error code the caller gets. */
type Outcome = BundleState | `error:${string}`;

const STATES: BundleState[] = ['AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'HANDED_OVER', 'VERIFIED'];
const ACTORS: Actor[] = ['holder', 'other volunteer', 'coordinator', 'caretaker here', 'caretaker elsewhere'];
const OPS: Op[] = ['claim', 'release', 'pickup', 'verify', 'handOver', 'confirmReceived'];

const volunteerOnly = (o: Partial<Record<Actor, Outcome>>): Record<Actor, Outcome> => ({
  coordinator: 'error:NOT_HOLDER', 'caretaker here': 'error:NOT_HOLDER', 'caretaker elsewhere': 'error:NOT_HOLDER',
  holder: 'error:?', 'other volunteer': 'error:?', ...o,
});

/** The rules, written out by hand from the bundle lifecycle. */
const EXPECT: Record<Op, Record<BundleState, Record<Actor, Outcome>>> = {
  claim: {
    AVAILABLE: volunteerOnly({ holder: 'RESERVED', 'other volunteer': 'RESERVED' }),
    RESERVED: volunteerOnly({ holder: 'error:BUNDLE_TAKEN', 'other volunteer': 'error:BUNDLE_TAKEN' }),
    IN_TRANSIT: volunteerOnly({ holder: 'error:BUNDLE_TAKEN', 'other volunteer': 'error:BUNDLE_TAKEN' }),
    HANDED_OVER: volunteerOnly({ holder: 'error:BUNDLE_TAKEN', 'other volunteer': 'error:BUNDLE_TAKEN' }),
    VERIFIED: volunteerOnly({ holder: 'error:BUNDLE_TAKEN', 'other volunteer': 'error:BUNDLE_TAKEN' }),
  },
  release: Object.fromEntries(
    STATES.map((s) => [s, {
      holder: s === 'RESERVED' ? 'AVAILABLE' : s,
      'other volunteer': s === 'RESERVED' ? 'error:NOT_HOLDER' : s,
      coordinator: s === 'RESERVED' ? 'AVAILABLE' : s,
      'caretaker here': 'error:NOT_HOLDER',
      'caretaker elsewhere': 'error:NOT_HOLDER',
    }]),
  ) as unknown as Record<BundleState, Record<Actor, Outcome>>,
  pickup: {
    AVAILABLE: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
    RESERVED: volunteerOnly({ holder: 'IN_TRANSIT', 'other volunteer': 'error:NOT_HOLDER' }),
    IN_TRANSIT: volunteerOnly({ holder: 'IN_TRANSIT', 'other volunteer': 'error:BAD_STATE' }),
    HANDED_OVER: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
    VERIFIED: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
  },
  verify: {
    AVAILABLE: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
    RESERVED: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
    IN_TRANSIT: volunteerOnly({ holder: 'VERIFIED', 'other volunteer': 'error:NOT_HOLDER' }),
    HANDED_OVER: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
    VERIFIED: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
  },
  handOver: {
    AVAILABLE: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
    RESERVED: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
    IN_TRANSIT: volunteerOnly({ holder: 'HANDED_OVER', 'other volunteer': 'error:NOT_HOLDER' }),
    HANDED_OVER: volunteerOnly({ holder: 'HANDED_OVER', 'other volunteer': 'error:BAD_STATE' }),
    VERIFIED: volunteerOnly({ holder: 'error:BAD_STATE', 'other volunteer': 'error:BAD_STATE' }),
  },
  confirmReceived: Object.fromEntries(
    STATES.map((s) => {
      const here: Outcome = s === 'AVAILABLE' ? 'error:NOT_HOLDER' : s === 'IN_TRANSIT' || s === 'HANDED_OVER' ? 'VERIFIED' : 'error:BAD_STATE';
      return [s, { holder: 'error:NOT_HOLDER', 'other volunteer': 'error:NOT_HOLDER', coordinator: here, 'caretaker here': here, 'caretaker elsewhere': 'error:NOT_HOLDER' }];
    }),
  ) as unknown as Record<BundleState, Record<Actor, Outcome>>,
};

describe('every action from every state by every account', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  let svc: RazaiService;
  let n = 0;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 0);
    await ctx.ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 5000, actor: 'caretaker' });
    svc = new RazaiService({ ledger: ctx.ledger, forecasts: noForecasts, publish: async () => undefined, now: ctx.clock.now });
  });
  afterAll(() => ctx.cleanup());

  const callers = (k: number): Record<Actor, Caller> => ({
    holder: { userId: `H${k}`, role: 'volunteer', name: `Holder ${k}` },
    'other volunteer': { userId: `O${k}`, role: 'volunteer', name: `Other ${k}` },
    coordinator: { userId: 'C1', role: 'coordinator', name: 'Coordinator' },
    'caretaker here': { userId: 'K1', role: 'caretaker', name: 'Caretaker', shelterId: 'S-SKK' },
    'caretaker elsewhere': { userId: 'K2', role: 'caretaker', name: 'Caretaker 2', shelterId: 'S-NZM' },
  });

  /** Log a bundle and walk it to the starting state with its own holder. Returns the handover code once there is one. */
  async function bundleIn(state: BundleState, who: Record<Actor, Caller>) {
    const id = `M-${++n}`;
    await ctx.ledger.logBundle({ id, pointId: 'P-HOSTEL', item: 'BLANKET', qty: 5, actor: 'coordinator', seeded: true });
    let code = '0000';
    if (state === 'AVAILABLE') return { id, code };
    await svc.call('claim', { bundleId: id, shelterId: 'S-SKK', requestId: randomUUID() }, who.holder);
    code = (await ctx.ledger.incomingFor('S-SKK')).find((i) => i.bundleId === id)!.code;
    if (state === 'RESERVED') return { id, code };
    await svc.call('pickup', { bundleId: id, scannedId: id, requestId: randomUUID() }, who.holder);
    if (state === 'IN_TRANSIT') return { id, code };
    if (state === 'HANDED_OVER') await svc.call('handOver', { bundleId: id, requestId: randomUUID() }, who.holder);
    else await svc.call('verify', { bundleId: id, code, requestId: randomUUID() }, who.holder);
    return { id, code };
  }

  const cases = OPS.flatMap((op) => STATES.flatMap((state) => ACTORS.map((actor) => [op, state, actor, EXPECT[op][state][actor]] as const)));

  it.each(cases)('%s on a %s bundle by the %s: %s', async (op, state, actor, expected) => {
    const k = n + 1;
    const who = callers(k);
    const { id, code } = await bundleIn(state, who);
    const input: Record<string, unknown> = { bundleId: id, requestId: randomUUID() };
    if (op === 'claim') input.shelterId = 'S-SKK';
    if (op === 'pickup') input.scannedId = id;
    if (op === 'verify') input.code = code;
    if (op === 'confirmReceived' && actor === 'coordinator') input.shelterId = 'S-SKK';

    let error: string | undefined;
    try {
      await svc.call(op, input, who[actor]);
    } catch (e) {
      if (!(e instanceof RazaiError)) throw e;
      error = e.code;
    }
    const after = (await ctx.ledger.getBundle(id))!.state;
    if (expected.startsWith('error:')) {
      expect(error).toBe(expected.slice(6));
      expect(after).toBe(state);
    } else {
      expect(error).toBeUndefined();
      expect(after).toBe(expected);
    }

    // Whatever happened, the books still balance and the history still checks out.
    const balance = checkBalance(await ctx.ledger.snapshot());
    expect(balance.violations).toEqual([]);
    expect(await ctx.ledger.custody(id)).toMatchObject({ intact: true });
  });
});

describe('who may call what', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  let svc: RazaiService;
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 0);
    await ctx.ledger.logBundle({ id: 'B-ROLE', pointId: 'P-HOSTEL', item: 'BLANKET', qty: 1, actor: 'coordinator', seeded: true });
    svc = new RazaiService({ ledger: ctx.ledger, forecasts: noForecasts, publish: async () => undefined, now: ctx.clock.now });
  });
  afterAll(() => ctx.cleanup());

  const ROLES: Role[] = ['coordinator', 'volunteer', 'caretaker'];
  const caller = (role: Role): Caller => ({ userId: `${role}-1`, role, name: role, shelterId: role === 'caretaker' ? 'S-SKK' : undefined });

  // Inputs that are valid, so the only thing that can stop the call is who is making it.
  const OPS_AND_ROLES: [string, Record<string, unknown>, Role[]][] = [
    ['me', {}, ['coordinator', 'volunteer', 'caretaker']],
    ['dashboard', {}, ['coordinator', 'volunteer', 'caretaker']],
    ['compare', {}, ['coordinator']],
    ['frostline', {}, ['coordinator']],
    ['myRuns', {}, ['volunteer']],
    ['incoming', { shelterId: 'S-SKK' }, ['coordinator', 'caretaker']],
    ['bundleHistory', { bundleId: 'B-ROLE' }, ['coordinator']],
    ['custody', { bundleId: 'B-ROLE' }, ['coordinator']],
    ['auditCustody', {}, ['coordinator']],
    ['openDonation', { pointId: 'P-HOSTEL' }, ['coordinator']],
    ['setNeed', { shelterId: 'S-SKK', item: 'THERMAL', requested: 3 }, ['coordinator', 'caretaker']],
    ['reconfirmNeed', { shelterId: 'S-SKK', item: 'THERMAL' }, ['coordinator', 'caretaker']],
    ['telegramLinkCode', {}, ['volunteer', 'caretaker']],
    ['setAvailable', { available: true }, ['volunteer']],
  ];
  const cases = OPS_AND_ROLES.flatMap(([op, input, allowed]) => ROLES.map((role) => [op, role, allowed.includes(role), input] as const));

  it.each(cases)('%s by a %s: allowed %s', async (op, role, allowed, input) => {
    const run = svc.call(op, { ...input }, caller(role));
    if (allowed) await expect(run).resolves.toBeDefined();
    else await expect(run).rejects.toMatchObject({ code: expect.stringMatching(/^(NOT_HOLDER|INVALID_INPUT)$/) });
  });

  const volunteerWrites = ['claim', 'pickup', 'verify', 'handOver', 'acceptRedirect', 'declineRedirect', 'setAvailable'];
  it.each(volunteerWrites.flatMap((op) => (['coordinator', 'caretaker'] as Role[]).map((r) => [op, r] as const)))('%s is refused for a %s', async (op, role) => {
    await expect(svc.call(op, { bundleId: 'B-1', requestId: 'r', code: '1234', scannedId: 'B-1', available: true }, caller(role))).rejects.toMatchObject({ code: 'NOT_HOLDER' });
  });
  it.each([['logBundle'], ['rushTest'], ['compare'], ['frostline'], ['auditCustody']])('%s is refused for volunteers and caretakers', async (op) => {
    for (const role of ['volunteer', 'caretaker'] as Role[]) {
      await expect(svc.call(op, { pointId: 'P-HOSTEL', item: 'BLANKET', qty: 1, requestId: 'r' }, caller(role))).rejects.toMatchObject({ code: 'NOT_HOLDER' });
    }
  });
  it.each(['incoming', 'setNeed', 'reconfirmNeed', 'confirmReceived'])('%s refuses a caretaker whose account has no shelter yet', async (op) => {
    await expect(svc.call(op, { item: 'BLANKET', requested: 1, bundleId: 'B', requestId: 'r' }, { userId: 'k', role: 'caretaker', name: 'k' })).rejects.toMatchObject({
      code: 'NOT_HOLDER', message: 'Your account is not linked to a shelter yet',
    });
  });
  it('makes a caretaker act for their own shelter even when they name another', async () => {
    await svc.call('setNeed', { shelterId: 'S-NZM', item: 'JACKET_CHILD', requested: 7 }, caller('caretaker'));
    const snap = await ctx.ledger.snapshot();
    expect(snap.needs.find((x) => x.shelterId === 'S-SKK' && x.item === 'JACKET_CHILD')?.requested).toBe(7);
    expect(snap.needs.find((x) => x.shelterId === 'S-NZM' && x.item === 'JACKET_CHILD')).toBeUndefined();
  });

  const writes: [string, boolean][] = [
    ['me', false], ['dashboard', false], ['compare', false], ['frostline', false], ['myRuns', false], ['incoming', false], ['bundleHistory', false],
    ['custody', false], ['auditCustody', false], ['logBundle', true], ['openDonation', true], ['setNeed', true], ['rushTest', true],
    ['telegramLinkCode', true], ['reconfirmNeed', true], ['confirmReceived', true], ['claim', true], ['setAvailable', true],
    ['release', true], ['pickup', true], ['verify', true], ['handOver', true], ['acceptRedirect', true], ['declineRedirect', true],
  ];
  it.each(writes)('%s must arrive as a write: %s', (op, write) => {
    expect(svc.isWrite(op)).toBe(write);
  });
  it('lists exactly those operations', () => {
    expect(svc.operations.sort()).toEqual(writes.map(([op]) => op).sort());
  });
  it.each(['drop', 'DELETE', '__proto__', 'constructor', 'toString', 'hasOwnProperty', ''])('refuses an unknown operation "%s"', async (op) => {
    await expect(svc.call(op, {}, caller('coordinator'))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(svc.isWrite(op)).toBeUndefined();
  });
});

describe('bad input is refused before it reaches the database', () => {
  let ctx: Awaited<ReturnType<typeof freshLedger>>;
  let svc: RazaiService;
  const coordinator: Caller = { userId: 'C1', role: 'coordinator', name: 'C' };
  const volunteer: Caller = { userId: 'V1', role: 'volunteer', name: 'V' };
  beforeAll(async () => {
    ctx = await freshLedger();
    await seed(ctx.ledger, 1);
    svc = new RazaiService({ ledger: ctx.ledger, forecasts: noForecasts, publish: async () => undefined, now: ctx.clock.now });
  });
  afterAll(() => ctx.cleanup());

  const okBundle = { pointId: 'P-HOSTEL', item: 'BLANKET', qty: 10, requestId: 'r1' };
  const badBundles: [string, Record<string, unknown>][] = [
    ['no desk', { ...okBundle, pointId: undefined }], ['empty desk', { ...okBundle, pointId: '  ' }], ['desk id too long', { ...okBundle, pointId: 'P'.repeat(65) }],
    ['unknown item', { ...okBundle, item: 'SOCKS' }], ['lower-case item', { ...okBundle, item: 'blanket' }], ['no item', { ...okBundle, item: undefined }],
    ['zero items', { ...okBundle, qty: 0 }], ['negative items', { ...okBundle, qty: -4 }], ['too many items', { ...okBundle, qty: 201 }],
    ['half an item', { ...okBundle, qty: 2.5 }], ['quantity as text', { ...okBundle, qty: '10' }], ['no request id', { ...okBundle, requestId: undefined }],
    ['email without @', { ...okBundle, donorEmail: 'donor.example.com' }], ['email without domain', { ...okBundle, donorEmail: 'donor@' }],
    ['email with spaces', { ...okBundle, donorEmail: 'do nor@example.com' }], ['email too long', { ...okBundle, donorEmail: `${'a'.repeat(250)}@x.in` }],
    ['donation code too short', { ...okBundle, donationCode: 'D-12' }], ['donation code nonsense', { ...okBundle, donationCode: 'hello' }],
  ];
  it.each(badBundles)('logging a bundle with %s', async (_name, input) => {
    await expect(svc.call('logBundle', input, coordinator)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  const badNeeds: [string, Record<string, unknown>][] = [
    ['a negative need', { shelterId: 'S-SKK', item: 'BLANKET', requested: -1 }], ['a need past 5000', { shelterId: 'S-SKK', item: 'BLANKET', requested: 5001 }],
    ['a fractional need', { shelterId: 'S-SKK', item: 'BLANKET', requested: 1.5 }], ['a need as text', { shelterId: 'S-SKK', item: 'BLANKET', requested: '20' }],
    ['no shelter', { item: 'BLANKET', requested: 3 }], ['an unknown item', { shelterId: 'S-SKK', item: 'TENT', requested: 3 }],
  ];
  it.each(badNeeds)('setting %s', async (_name, input) => {
    await expect(svc.call('setNeed', input, coordinator)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it.each(['abcd', '123', '12345', '12 3', '١٢٣٤', '', '12.4'])('a handover code "%s"', async (code) => {
    await expect(svc.call('verify', { bundleId: 'B-1', code, requestId: 'r' }, volunteer)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it.each([[{ lat: 91, lng: 77 }], [{ lat: 28, lng: 181 }], [{ lat: '28', lng: 77 }], [{ lat: 28 }]])('a volunteer location of %o', async (from) => {
    await expect(svc.call('myRuns', { from }, volunteer)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it.each([['yes'], [1], [null], [undefined]])('switching availability to %s', async (available) => {
    await expect(svc.call('setAvailable', { available }, volunteer)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it.each([9, 101, 50.5])('a rush test with %d volunteers', async (volunteers) => {
    await expect(svc.call('rushTest', { volunteers }, coordinator)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it.each([['claim', { shelterId: 'S-SKK', requestId: 'r' }], ['claim', { bundleId: 'B', requestId: 'r' }], ['claim', { bundleId: 'B', shelterId: 'S-SKK' }],
    ['pickup', { bundleId: 'B', requestId: 'r' }], ['handOver', { bundleId: 'B' }], ['acceptRedirect', { requestId: 'r' }]] as [string, Record<string, unknown>][])(
    '%s missing a field (%o)', async (op, input) => {
      await expect(svc.call(op, input, volunteer)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    });
  it.each(['', '   ', 'x'.repeat(21)])('a donation lookup for "%s"', async (code) => {
    await expect(svc.trackDonation({ code })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
