/**
 * The public lab: one run builds its own little drive next to the real one, races it, re-routes it, checks the
 * books, and deletes itself. Run here against DynamoDB Local with no stream, so the re-route is asked for inline.
 */
import { ScanCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LAB, fillTapsFor, labDone, labGate, runLab, volunteerName, type LabReport } from '../src/lab.js';
import { Ledger } from '../src/ledger.js';
import { handleStream } from '../src/stream.js';
import { RazaiError, isBusyError } from '../src/errors.js';
import { toClientError } from '../src/service.js';
import { bundles, freshLedger, seed } from './fixture.js';

describe('public lab run', () => {
  let env: Awaited<ReturnType<typeof freshLedger>>;
  let report: LabReport;
  let realBefore: string;

  beforeAll(async () => {
    env = await freshLedger();
    await seed(env.ledger, 3);
    await env.ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 30, actor: 'test' });
    await bundles(env.ledger, 2);
    realBefore = JSON.stringify(strip(await env.ledger.snapshot()));
    report = await runLab({ doc: env.ledger['doc'], table: env.table, ranOn: 'local', streamWaitMs: 0 });
  }, 120_000);
  afterAll(() => env.cleanup());

  const N = LAB.volunteers;
  const FILL = fillTapsFor(N);
  const BUNDLES = FILL + 2;

  it('250 taps on one bundle: exactly one gets it, every other phone is told who did', () => {
    const { taps, winner } = report.race;
    expect(taps).toHaveLength(N);
    expect(taps.filter((t) => t.outcome === 'GOT_IT')).toHaveLength(1);
    expect(winner).toBeTruthy();
    for (const t of taps.filter((x) => x.outcome !== 'GOT_IT')) {
      expect(t.outcome).toBe('BUNDLE_TAKEN');
      expect(t.message).toBe(`${winner} got it first.`);
      expect(t.check).toBe('#state = :available');
      expect(['read', 'transaction']).toContain(t.stage);
    }
    expect(report.race.stoppedByTransaction + report.race.sawItTaken).toBe(N - 1);
    expect(taps.filter((t) => t.outcome === 'ERROR' || t.outcome === 'BUSY_RETRY')).toEqual([]);
    expect(new Set(taps.map((t) => t.order)).size).toBe(N);
  });

  it('the same taps without a transaction tell at least one phone it got the bundle', () => {
    expect(report.race.naive?.taps).toBe(N);
    expect(report.race.naive?.toldYours).toBeGreaterThanOrEqual(1);
  });

  it('a shelter that needs two more bundles gets exactly two of 25 taps, and the winner cannot take a second run', () => {
    expect(report.fill.taps).toHaveLength(25);
    expect(report.fill.neededBefore).toBe(LAB.needFirst - LAB.bundleQty);
    expect(report.fill.won).toBe((LAB.needFirst - LAB.bundleQty) / LAB.bundleQty);
    expect(report.fill.refused).toBe(FILL - report.fill.won);
    for (const t of report.fill.taps.filter((x) => x.outcome !== 'GOT_IT')) expect(t.outcome).toBe('NEED_FILLED');
    expect(report.fill.busy?.outcome).toBe('VOLUNTEER_BUSY');
    expect(report.fill.busy?.volunteer).toBe(report.race.winner);
  });

  it('the books balance after the claims, with nothing double-booked or over-promised', () => {
    const b = report.booksAfterClaims;
    expect(b.ok).toBe(true);
    expect(b.donated).toBe(BUNDLES * LAB.bundleQty);
    expect(b.reserved).toBe(LAB.needFirst);
    expect(b.available).toBe(b.donated - LAB.needFirst);
    expect(b.doubleBooked).toBe(0);
    expect(b.overPromised).toBe(0);
    expect(b.needs[0]).toMatchObject({ requested: LAB.needFirst, pledged: LAB.needFirst, remaining: 0 });
  });

  it('when the need drops mid-ride, the surplus riders are offered the other shelter and the books still balance', () => {
    const r = report.reroute;
    expect(r.riders).toHaveLength(LAB.needFirst / LAB.bundleQty);
    expect(r.via).toBe('inline');
    expect(r.suggestions).toHaveLength((LAB.needFirst - LAB.needLowered) / LAB.bundleQty);
    for (const s of r.suggestions) expect(s.to).toBe('Jama Masjid shelter');
    expect(r.accepted).toBe(r.suggestions.length);
    expect(r.delivered?.shelter).toBe('Kashmere Gate shelter');
    const b = report.booksAfterReroute;
    expect(b.ok).toBe(true);
    expect(b.verified).toBe(LAB.bundleQty);
    expect(b.inTransit).toBe(LAB.needFirst - LAB.bundleQty);
    expect(b.needs.map((n) => n.remaining)).toEqual([0, 0]);
    expect(b.overPromised).toBe(0);
  });

  it('every custody step is sealed and none changed', () => {
    expect(report.seals.bundles).toBe(BUNDLES);
    expect(report.seals.changed).toBe(0);
    expect(report.seals.unsealed).toBe(0);
    expect(report.seals.steps).toBeGreaterThan(BUNDLES);
  });

  it('leaves the real drive exactly as it was and deletes every record it wrote', async () => {
    expect(JSON.stringify(strip(await env.ledger.snapshot()))).toBe(realBefore);
    const left = await env.ledger['doc'].send(new ScanCommand({ TableName: env.table }));
    const labLeft = (left.Items ?? []).filter((i) => JSON.stringify([i.PK, i.SK, i.GSI1PK]).includes(report.runId) && !String(i.PK).startsWith('IDEM#'));
    expect(labLeft).toEqual([]);
    expect(report.cleanup.deleted).toBeGreaterThan(N);
  });
});

describe('a hot item turning requests away', () => {
  it('is "tap again" to the phone, never "something went wrong"', () => {
    for (const name of ['ThrottlingException', 'ProvisionedThroughputExceededException', 'RequestLimitExceeded', 'TransactionConflictException', 'TransactionInProgressException']) {
      expect(isBusyError({ name })).toBe(true);
      expect(toClientError(Object.assign(new Error('x'), { name }))).toEqual({ code: 'BUSY_RETRY', message: 'Lots of claims at once. Tap again.' });
    }
    expect(isBusyError({ name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'None' }, { Code: 'ThrottlingError' }] })).toBe(true);
    expect(isBusyError({ name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ConditionalCheckFailed' }] })).toBe(false);
    expect(isBusyError({ name: 'ValidationException' })).toBe(false);
    expect(isBusyError(undefined)).toBe(false);
    expect(toClientError(new Error('boom')).code).toBe('INTERNAL');
  });

  it('a claim whose transaction DynamoDB throttles twice is retried and goes through once', async () => {
    const env = await freshLedger();
    try {
      const real = env.ledger['doc'];
      let throttled = 0;
      let armed = false;
      const doc = Object.create(real) as typeof real;
      doc.send = (async (cmd: { constructor: { name: string }; input: { TransactItems?: unknown[] } }) => {
        if (armed && cmd.constructor.name === 'TransactWriteCommand' && throttled < 2) {
          throttled++;
          throw Object.assign(new Error('Transaction cancelled'), {
            name: 'TransactionCanceledException',
            CancellationReasons: (cmd.input.TransactItems ?? []).map((_, i) => ({ Code: i === 0 ? 'ThrottlingError' : 'None' })),
          });
        }
        return real.send(cmd as never);
      }) as typeof real.send;
      const ledger = new Ledger({ doc, table: env.table, driveId: 'test' });
      await seed(ledger, 1);
      await ledger.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 10, actor: 't' });
      const [b] = await bundles(ledger, 1);
      armed = true;
      await ledger.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V1', requestId: 'thr-1' });
      expect(throttled).toBe(2);
      const snap = await ledger.snapshot();
      expect(snap.bundles.find((x) => x.id === b!.id)?.state).toBe('RESERVED');
      expect(snap.needs.find((n) => n.shelterId === 'S-SKK')?.pledged).toBe(10);
    } finally {
      await env.cleanup();
    }
  });
});

describe('lab sizes and names', () => {
  it('offers 250, 500 and 1,000 volunteers, each with a name of their own', () => {
    expect(new Set(Array.from({ length: 1000 }, (_, i) => volunteerName(i))).size).toBe(1000);
    expect(volunteerName(0)).toBe('Ravi');
    expect(volunteerName(50)).toBe('Ravi A.');
    expect([250, 500, 1000].map(fillTapsFor)).toEqual([25, 50, 100]);
  });

  it('refuses any other size', async () => {
    const env = await freshLedger();
    try {
      await expect(runLab({ doc: env.ledger['doc'], table: env.table, ranOn: 'local', volunteers: 5000 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    } finally {
      await env.cleanup();
    }
  });
});

describe('lab gate', () => {
  it('lets one run at a time through, keeps it shut 15 seconds after the run ends, and caps runs per hour', async () => {
    const env = await freshLedger();
    try {
      const doc = env.ledger['doc'];
      const t = Date.parse('2026-12-19T12:00:00Z');
      const at = (s: number) => new Date(t + s * 1000);
      await labGate(doc, env.table, { now: at(0) });
      // A long run is still going 40 seconds later: a second press is turned away.
      await expect(labGate(doc, env.table, { now: at(40) })).rejects.toMatchObject({ code: 'BUSY_RETRY' });
      await labDone(doc, env.table, { now: at(45) });
      await expect(labGate(doc, env.table, { now: at(55) })).rejects.toMatchObject({ code: 'BUSY_RETRY' });
      await labGate(doc, env.table, { now: at(61) });
      // A run that never reports back frees the lab after 90 seconds.
      await labGate(doc, env.table, { now: at(152), perHour: 3 });
      await labDone(doc, env.table, { now: at(160) });
      await expect(labGate(doc, env.table, { now: at(200), perHour: 3 })).rejects.toThrow(RazaiError);
      await labDone(doc, env.table, { now: at(200) });
      // A new hour starts a new count.
      await labGate(doc, env.table, { now: at(3600), perHour: 3 });
    } finally {
      await env.cleanup();
    }
  });
});

describe('stream re-routes for other drives', () => {
  it('re-plans a lab drive with its own ledger, and leaves drives it has no ledger for alone', async () => {
    const env = await freshLedger();
    try {
      const lab = new Ledger({ doc: env.ledger['doc'], table: env.table, driveId: 'LAB-T1' });
      await seed(lab, 2);
      await lab.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 10, actor: 't' });
      await lab.setNeed({ shelterId: 'S-NZM', item: 'BLANKET', requested: 10, actor: 't' });
      const [b] = await bundles(lab, 1);
      await lab.claim({ bundleId: b!.id, shelterId: 'S-SKK', volunteerId: 'V1', requestId: 'r1' });
      const lowered = await lab.setNeed({ shelterId: 'S-SKK', item: 'BLANKET', requested: 0, actor: 't' });
      const record = { eventName: 'MODIFY', newImage: { kind: 'need', GSI1PK: 'DRIVE#LAB-T1', ...lowered }, oldImage: { kind: 'need', remaining: 0 } };
      const published: string[] = [];
      const publish = async (c: { driveId: string }) => void published.push(c.driveId);

      expect(await handleStream([record], { ledger: env.ledger, publish })).toEqual([]);
      const acts = await handleStream([record], { ledger: env.ledger, publish, ledgerFor: (d) => (d === 'LAB-T1' ? lab : undefined) });
      expect(acts).toEqual(['replan:S-SKK:BLANKET:1']);
      expect(published).toEqual(['LAB-T1']);
      expect((await lab.snapshot()).suggestions).toHaveLength(1);
      expect((await env.ledger.snapshot()).suggestions).toHaveLength(0);
    } finally {
      await env.cleanup();
    }
  });
});

function strip(s: { takenAt?: string }) {
  const { takenAt: _t, ...rest } = s;
  return rest;
}
