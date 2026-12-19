/**
 * The public "Try to break it" lab. One press builds a small drive of its own in the real table, then throws at it
 * the three things a group chat gets wrong, through the same Ledger the app uses:
 *
 *  1. 250, 500 or 1,000 volunteers tap Claim on the same bundle at the same moment (and the same taps again, done the simple
 *     read-then-write way on a throwaway copy, to show what the transaction prevents);
 *  2. one in ten of them tap different bundles for a shelter that only needs two more, while the winner of the first
 *     race tries to grab a second run;
 *  3. riders are on the way when the shelter lowers its need, and the re-route has to arrive from the table's stream.
 *
 * After each step it reads the books back and checks they balance. Everything it wrote is deleted at the end.
 * It never touches the real drive: every record lives under its own drive id and its own keys.
 */
import { BatchGetCommand, BatchWriteCommand, GetCommand, QueryCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { checkBalance } from './balance.js';
import { RazaiError, isBusyError } from './errors.js';
import { GSI1, K, strip } from './keys.js';
import { Ledger } from './ledger.js';
import { percentiles } from './rush.js';
import type { Bundle, CollectionPoint, DriveTotals, Item, Need, RedirectSuggestion, Shelter, Snapshot, Volunteer } from './types.js';

export type LabOutcome = 'GOT_IT' | 'BUNDLE_TAKEN' | 'NEED_FILLED' | 'VOLUNTEER_BUSY' | 'BUSY_RETRY' | 'ERROR';

export interface LabTap {
  volunteer: string;
  bundleId: string;
  outcome: LabOutcome;
  /**
   * Where it was stopped: 'read' = the bundle already looked taken, so nothing was written;
   * 'transaction' = it read the bundle as free and DynamoDB's condition refused the write. Absent for winners.
   */
  stage?: 'read' | 'transaction';
  /** The condition in the claim transaction that refused it, as written in the code. */
  check?: string;
  message: string;
  /** From the tap to the ledger's answer, in ms, inside the API. */
  ms: number;
  /** Order in which the answers came back, from 1. */
  order: number;
  /** How many times this volunteer was told "tap again" before the answer above. */
  retaps?: number;
  /** For an unexpected failure only: the error's name, so it can be looked into. */
  error?: string;
}

export interface LabBooks {
  donated: number;
  available: number;
  reserved: number;
  inTransit: number;
  handedOver: number;
  verified: number;
  ok: boolean;
  needs: { shelter: string; requested: number; pledged: number; received: number; remaining: number }[];
  /** Bundles with more than one holder, and shelters promised more than they asked for. Both are 0 after claims and after the re-route. */
  doubleBooked: number;
  overPromised: number;
}

export interface LabReport {
  runId: string;
  ranOn: 'aws' | 'local';
  region?: string;
  requestId?: string;
  startedAt: string;
  ms: number;
  bundleQty: number;
  shelters: { id: string; name: string; lat: number; lng: number }[];
  point: { id: string; name: string; lat: number; lng: number };
  volunteers: number;
  race: {
    bundleId: string;
    shelter: string;
    taps: LabTap[];
    winner?: string;
    /** Taps told "Lots of claims at once. Tap again." that tapped again (counted over both races). */
    retapped: number;
    stoppedByTransaction: number;
    sawItTaken: number;
    claimMs: { p50: number; p99: number; max: number };
    /** The same taps without a transaction: how many phones were told the bundle was theirs. */
    naive?: { taps: number; toldYours: number };
  };
  fill: { shelter: string; neededBefore: number; taps: LabTap[]; won: number; refused: number; busy?: LabTap };
  booksAfterClaims: LabBooks;
  reroute: {
    shelter: string;
    to: string;
    neededBefore: number;
    neededNow: number;
    riders: string[];
    suggestions: { volunteer: string; bundleId: string; to: string; extraKm: number; reason: string }[];
    /** From the need changing to the suggestions being readable, in ms. */
    heardAfterMs?: number;
    /** 'stream' = written by the DynamoDB Streams handler; 'inline' = the lab asked the ledger itself (no stream running). */
    via: 'stream' | 'inline' | 'none';
    accepted: number;
    delivered?: { volunteer: string; bundleId: string; shelter: string };
  };
  booksAfterReroute: LabBooks;
  seals: { bundles: number; steps: number; changed: number; unsealed: number };
  cleanup: { deleted: number };
}

const NAMES = [
  'Ravi', 'Aisha', 'Kabir', 'Meera', 'Arjun', 'Sana', 'Dev', 'Ishita', 'Rohan', 'Zoya',
  'Vikram', 'Ananya', 'Faizan', 'Priya', 'Harpreet', 'Nikhil', 'Tanvi', 'Imran', 'Pooja', 'Sameer',
  'Kavya', 'Aditya', 'Noor', 'Rahul', 'Simran', 'Yash', 'Fatima', 'Karan', 'Riya', 'Manav',
  'Ayesha', 'Siddharth', 'Nandini', 'Omar', 'Diya', 'Gurpreet', 'Aman', 'Shreya', 'Varun', 'Mehak',
  'Kunal', 'Sara', 'Abhishek', 'Jasleen', 'Tushar', 'Neha', 'Irfan', 'Lavanya', 'Parth', 'Ruhi',
];

const INITIALS = 'ABCDEGHJKLMNPRSTVWY'.split('');

/** First names for the first 50, then the same names with an initial (Ravi K.): 1,000 names, none repeated. */
export function volunteerName(i: number): string {
  const first = NAMES[i % NAMES.length]!;
  return i < NAMES.length ? first : `${first} ${INITIALS[(Math.floor(i / NAMES.length) - 1) % INITIALS.length]}.`;
}

/** How many volunteers a run can race. The page offers these three sizes. */
export const LAB_SIZES = [250, 500, 1000] as const;
export type LabSize = (typeof LAB_SIZES)[number];

export const LAB = {
  volunteers: 250 as LabSize,
  bundleQty: 2,
  /** Kashmere Gate asks for 6 blankets (3 bundles), Jama Masjid for 4 (2 bundles). */
  needFirst: 6,
  needSecond: 4,
  /** What Kashmere Gate lowers its need to while riders are on the way. */
  needLowered: 2,
};

/** One in ten volunteers then races for the almost-covered shelter, each on a different bundle. */
export function fillTapsFor(volunteers: number): number {
  return Math.max(8, Math.round(volunteers / 10));
}

const CHECKS: Partial<Record<LabOutcome, string>> = {
  BUNDLE_TAKEN: '#state = :available',
  NEED_FILLED: 'remaining >= :q',
  VOLUNTEER_BUSY: 'attribute_not_exists(activeBundleId)',
};

export interface LabDeps {
  doc: DynamoDBDocumentClient;
  table: string;
  ranOn: 'aws' | 'local';
  region?: string;
  requestId?: string;
  /** How long to wait for the stream to write the re-route before asking the ledger directly. 0 = don't wait. */
  streamWaitMs?: number;
  runId?: string;
  now?: () => Date;
  /** 250, 500 or 1,000. Anything else is refused. */
  volunteers?: number;
}

function newRunId(): string {
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[Math.floor(Math.random() * alphabet.length)];
  return s;
}

export async function runLab(deps: LabDeps): Promise<LabReport> {
  const t0 = Date.now();
  const runId = deps.runId ?? newRunId();
  const driveId = `LAB-${runId}`;
  const ledger = new Ledger({ doc: deps.doc, table: deps.table, driveId, now: deps.now, forecasts: () => ({}) });
  const id = (s: string) => `LAB${runId}-${s}`;
  const point = { id: id('DESK'), name: 'Gurudwara collection desk', lat: 28.6567, lng: 77.231 };
  const first = { id: id('KG'), name: 'Kashmere Gate shelter', area: 'North', lat: 28.6675, lng: 77.228, capacity: 80, occupancy: 76, hasChildren: true, hasElderly: true };
  const second = { id: id('JM'), name: 'Jama Masjid shelter', area: 'Central', lat: 28.6507, lng: 77.2334, capacity: 60, occupancy: 41, hasChildren: true, hasElderly: false };
  const size = deps.volunteers ?? LAB.volunteers;
  if (!(LAB_SIZES as readonly number[]).includes(size)) throw new RazaiError('INVALID_INPUT', `The lab races ${LAB_SIZES.join(', ')} volunteers`);
  const fillCount = fillTapsFor(size);
  const vols = Array.from({ length: size }, (_, i) => ({ id: `lab-${runId}-${i + 1}`, name: volunteerName(i) }));
  const nameOf = new Map(vols.map((v) => [v.id, v.name]));
  // One bundle for the big race, one per volunteer in the fill race, and one spare the race's winner reaches for.
  const bundleIds = Array.from({ length: fillCount + 2 }, (_, i) => `B-L${runId}${String(i + 1).padStart(3, '0')}`);
  const keys = new Set<string>([`DRIVE#${driveId}`, `SHELTER#${first.id}`, `SHELTER#${second.id}`, `POINT#${point.id}`]);
  for (const v of vols) keys.add(`VOL#${v.id}`);
  for (const b of bundleIds) keys.add(`BUNDLE#${b}`);

  // The books are read item by item with strongly consistent reads of every record the lab wrote. The drive index
  // (GSI1) the app's dashboard reads from is eventually consistent, so right after a write it can briefly show half a
  // change; checking the books against it would report a problem that isn't there.
  const read = (riding: Bundle[] = []) =>
    readDrive(deps.doc, deps.table, driveId, {
      points: [point.id],
      shelters: [first.id, second.id],
      needs: [first.id, second.id].map((id) => [id, 'BLANKET'] as [string, Item]),
      bundles: bundleIds,
      volunteers: vols.map((v) => v.id),
      suggestions: riding.filter((b) => b.holderId).map((b) => [b.holderId!, b.id] as [string, string]),
    });

  let report: LabReport;
  let deleted = 0;
  try {
    // ---------------------------------------------------------------- the drive
    await ledger.putPoint({ ...point, seeded: true });
    await Promise.all([ledger.putShelter({ ...first, seeded: true }), ledger.putShelter({ ...second, seeded: true })]);
    await ledger.setNeed({ shelterId: first.id, item: 'BLANKET', requested: LAB.needFirst, actor: 'lab' });
    await ledger.setNeed({ shelterId: second.id, item: 'BLANKET', requested: LAB.needSecond, actor: 'lab' });
    for (const b of bundleIds) await ledger.logBundle({ id: b, pointId: point.id, item: 'BLANKET', qty: LAB.bundleQty, actor: 'lab', seeded: true });
    await inBatches(vols, 50, (v) => ledger.ensureVolunteer(v.id, v.name));

    // ---------------------------------------------------------------- 1. every volunteer taps the same bundle
    let order = 0;
    let retapped = 0;
    const tap = async (volunteerId: string, bundleId: string, shelterId: string, req: string): Promise<LabTap> => {
      const started = performance.now();
      const claim = () => ledger.claim({ bundleId, shelterId, volunteerId, requestId: `lab-${runId}-${req}-${volunteerId}` });
      let retaps = 0;
      for (;;) {
        try {
          await claim();
          return { volunteer: nameOf.get(volunteerId)!, bundleId, outcome: 'GOT_IT', message: 'Yours. Pick it up within 20 minutes.', ms: ms(started), order: ++order, retaps };
        } catch (e) {
          // "Lots of claims at once. Tap again." is what the phone says when DynamoDB turned the request away because
          // too much was happening on that one item. A person taps again a moment later, so the lab does too, up to
          // three times, with the same request id (so a claim that did go through is never made twice).
          const busy = (e instanceof RazaiError && e.code === 'BUSY_RETRY') || isBusyError(e);
          if (busy && retaps < 3) {
            if (retaps === 0) retapped++;
            retaps++;
            await new Promise((r) => setTimeout(r, 250 * retaps + Math.random() * 750 * retaps));
            continue;
          }
          const outcome: LabOutcome = busy
            ? 'BUSY_RETRY'
            : e instanceof RazaiError && (e.code === 'BUNDLE_TAKEN' || e.code === 'NEED_FILLED' || e.code === 'VOLUNTEER_BUSY')
              ? e.code
              : 'ERROR';
          const holder = e instanceof RazaiError ? nameOf.get(String(e.detail?.holderId ?? '')) : undefined;
          const stage = outcome === 'BUNDLE_TAKEN' ? (e as RazaiError).detail?.stage === 'read' ? 'read' : 'transaction' : outcome === 'NEED_FILLED' || outcome === 'VOLUNTEER_BUSY' ? 'transaction' : undefined;
          const message =
            outcome === 'BUNDLE_TAKEN'
              ? `${holder ?? 'Someone'} got it first.`
              : outcome === 'BUSY_RETRY'
                ? 'Lots of claims at once. Tap again.'
                : outcome === 'ERROR'
                  ? 'Something went wrong.'
                  : (e as RazaiError).message;
          const error = outcome === 'ERROR' ? `${(e as Error)?.name ?? 'Error'}: ${String((e as Error)?.message ?? '').slice(0, 120)}` : undefined;
          return { volunteer: nameOf.get(volunteerId)!, bundleId, outcome, stage, check: CHECKS[outcome], message, ms: ms(started), order: ++order, retaps, error };
        }
      }
    };

    // Every phone already has the app open: one connection per volunteer is opened before the taps, so all of them
    // leave together instead of waiting on a TLS handshake each. (A cheap read of the lab's own gate record.)
    await Promise.all(vols.map(() => deps.doc.send(new GetCommand({ TableName: deps.table, Key: { PK: 'LAB#GATE', SK: 'LAST' } })).catch(() => undefined)));

    const raceBundle = bundleIds[0]!;
    const raceTaps = await Promise.all(vols.map((v) => tap(v.id, raceBundle, first.id, 'race')));
    const winnerTap = raceTaps.find((t) => t.outcome === 'GOT_IT');
    let naive: LabReport['race']['naive'];
    try {
      const told = await ledger.naiveRace(runId, vols.map((v) => ({ volunteerId: v.id, bundleId: raceBundle })));
      naive = { taps: vols.length, toldYours: told.get(raceBundle) ?? 0 };
    } catch {
      naive = undefined;
    }

    // ---------------------------------------------------------------- 2. a shelter that only needs two more
    const before = (await read()).needs.find((n) => n.shelterId === first.id)!;
    const winnerId = vols.find((v) => v.name === winnerTap?.volunteer)?.id;
    const losers = vols.filter((v) => v.id !== winnerId).slice(0, fillCount);
    const fillBundles = bundleIds.slice(1, 1 + fillCount);
    const spare = bundleIds[1 + fillCount]!;
    order = 0;
    const [fillTaps, busy] = await Promise.all([
      Promise.all(losers.map((v, i) => tap(v.id, fillBundles[i]!, first.id, 'fill'))),
      winnerId ? tap(winnerId, spare, second.id, 'second') : Promise.resolve(undefined),
    ]);
    const booksAfterClaims = books(await read(), [first, second]);

    // ---------------------------------------------------------------- 3. the need drops while they ride
    const snap = await read();
    const riding = snap.bundles.filter((b) => b.state === 'RESERVED' && b.shelterId === first.id);
    await Promise.all(riding.map((b) => ledger.pickup({ bundleId: b.id, scannedId: b.id, volunteerId: b.holderId!, requestId: `lab-${runId}-pick-${b.id}` })));
    const neededBefore = (await read()).needs.find((n) => n.shelterId === first.id)!.requested;
    const changedAt = performance.now();
    await ledger.setNeed({ shelterId: first.id, item: 'BLANKET', requested: LAB.needLowered, actor: 'lab caretaker', via: 'lab' });

    let via: LabReport['reroute']['via'] = 'none';
    let heardAfterMs: number | undefined;
    let open = await waitFor(async () => (await read(riding)).suggestions.filter((s) => s.fromShelterId === first.id && s.status === 'OPEN'), deps.streamWaitMs ?? 0);
    if (open.length) {
      via = 'stream';
      heardAfterMs = ms(changedAt);
    } else {
      // No stream is running (unit tests): ask the ledger directly, the same call the stream handler makes.
      open = await ledger.suggestRedirects({ shelterId: first.id, item: 'BLANKET' });
      if (open.length) {
        via = 'inline';
        heardAfterMs = ms(changedAt);
      }
    }
    let accepted = 0;
    for (const s of open) {
      await ledger.acceptRedirect({ volunteerId: s.volunteerId, bundleId: s.bundleId, requestId: `lab-${runId}-accept-${s.bundleId}` });
      accepted++;
    }
    // The rider who kept going hands over at Kashmere Gate with the code the caretaker reads out.
    let delivered: LabReport['reroute']['delivered'];
    const stayed = riding.find((b) => !open.some((s) => s.bundleId === b.id));
    if (stayed) {
      const code = (await ledger.incomingFor(first.id)).find((i) => i.bundleId === stayed.id)?.code;
      if (code) {
        await ledger.verifyWithCode({ bundleId: stayed.id, volunteerId: stayed.holderId!, code, requestId: `lab-${runId}-verify-${stayed.id}` });
        delivered = { volunteer: nameOf.get(stayed.holderId!)!, bundleId: stayed.id, shelter: first.name };
      }
    }
    const booksAfterReroute = books(await read(), [first, second]);
    const audit = await ledger.auditCustody();

    report = {
      runId,
      ranOn: deps.ranOn,
      region: deps.region,
      requestId: deps.requestId,
      startedAt: new Date(t0).toISOString(),
      ms: 0,
      bundleQty: LAB.bundleQty,
      volunteers: size,
      shelters: [first, second].map(({ id, name, lat, lng }) => ({ id, name, lat, lng })),
      point,
      race: {
        bundleId: raceBundle,
        shelter: first.name,
        taps: raceTaps,
        winner: winnerTap?.volunteer,
        retapped,
        stoppedByTransaction: raceTaps.filter((t) => t.outcome === 'BUNDLE_TAKEN' && t.stage === 'transaction').length,
        sawItTaken: raceTaps.filter((t) => t.outcome === 'BUNDLE_TAKEN' && t.stage === 'read').length,
        claimMs: percentiles(raceTaps.map((t) => t.ms)),
        naive,
      },
      fill: {
        shelter: first.name,
        neededBefore: before.remaining,
        taps: fillTaps,
        won: fillTaps.filter((t) => t.outcome === 'GOT_IT').length,
        refused: fillTaps.filter((t) => t.outcome !== 'GOT_IT').length,
        busy,
      },
      booksAfterClaims,
      reroute: {
        shelter: first.name,
        to: second.name,
        neededBefore,
        neededNow: LAB.needLowered,
        riders: riding.map((b) => nameOf.get(b.holderId!)!),
        suggestions: open.map((s) => ({
          volunteer: nameOf.get(s.volunteerId)!,
          bundleId: s.bundleId,
          to: s.toShelterId === second.id ? second.name : s.toShelterId,
          extraKm: s.extraKm,
          reason: s.reason,
        })),
        heardAfterMs,
        via,
        accepted,
        delivered,
      },
      booksAfterReroute,
      seals: { bundles: audit.bundles, steps: audit.steps, changed: audit.broken.length, unsealed: audit.unsealed },
      cleanup: { deleted: 0 },
    };
  } finally {
    // Runs on success and on failure, so a lab never leaves records behind.
    deleted = await removeLab(deps.doc, deps.table, driveId, keys).catch(() => 0);
  }
  report.cleanup.deleted = deleted;
  report.ms = Date.now() - t0;
  return report;
}

function books(snap: Snapshot, shelters: { id: string; name: string }[]): LabBooks {
  const bal = checkBalance(snap);
  const row = bal.items.find((i) => i.item === ('BLANKET' satisfies Item))!;
  // Counted from the volunteers' side: how many volunteers think they are carrying each bundle.
  const holders = new Map<string, number>();
  for (const v of snap.volunteers) if (v.activeBundleId) holders.set(v.activeBundleId, (holders.get(v.activeBundleId) ?? 0) + 1);
  return {
    donated: row.donated,
    available: row.available,
    reserved: row.reserved,
    inTransit: row.inTransit,
    handedOver: row.handedOver,
    verified: row.verified,
    ok: bal.ok,
    needs: shelters.map((s) => {
      const n = snap.needs.find((x) => x.shelterId === s.id && x.item === 'BLANKET');
      return { shelter: s.name, requested: n?.requested ?? 0, pledged: n?.pledged ?? 0, received: n?.received ?? 0, remaining: n?.remaining ?? 0 };
    }),
    doubleBooked: [...holders.values()].filter((n) => n > 1).length,
    overPromised: snap.needs.filter((n) => n.remaining < 0).length,
  };
}

/** Read the given records of a drive with strongly consistent reads, shaped like Ledger.snapshot(). */
export async function readDrive(
  doc: DynamoDBDocumentClient,
  table: string,
  driveId: string,
  ids: { points: string[]; shelters: string[]; needs: [string, Item][]; bundles: string[]; volunteers: string[]; suggestions: [string, string][] },
): Promise<Snapshot> {
  const keys = [
    K.totals(driveId),
    ...ids.points.map(K.point),
    ...ids.shelters.map(K.shelter),
    ...ids.needs.map(([s, i]) => K.need(s, i)),
    ...ids.bundles.map(K.bundle),
    ...ids.volunteers.map(K.volunteer),
    ...ids.suggestions.map(([v, b]) => K.suggestion(v, b)),
  ];
  const items: Record<string, unknown>[] = [];
  const chunks: { PK: string; SK: string }[][] = [];
  for (let i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));
  await inBatches(chunks, 10, async (chunk) => {
    let req: Record<string, { Keys: Record<string, unknown>[]; ConsistentRead: boolean }> | undefined = { [table]: { Keys: chunk, ConsistentRead: true } };
    for (let attempt = 0; req && Object.keys(req).length; attempt++) {
      if (attempt > 8) throw new Error('Could not read the lab drive back');
      const out = await doc.send(new BatchGetCommand({ RequestItems: req }));
      items.push(...((out.Responses?.[table] ?? []) as Record<string, unknown>[]));
      req = out.UnprocessedKeys as typeof req;
      if (req && Object.keys(req).length) await new Promise((r) => setTimeout(r, 40 * 2 ** attempt));
    }
  });
  const of = <T,>(kind: string) => items.filter((i) => i.kind === kind).map((i) => strip<T>(i));
  const totals = of<DriveTotals>('totals')[0] ?? { driveId, donated: {} };
  return {
    driveId,
    points: of<CollectionPoint>('point'),
    shelters: of<Shelter>('shelter'),
    needs: of<Need>('need'),
    bundles: of<Bundle>('bundle'),
    volunteers: of<Volunteer>('volunteer'),
    suggestions: of<RedirectSuggestion>('suggestion'),
    totals,
    takenAt: new Date().toISOString(),
  };
}

/** Delete every record the lab wrote: its drive index, and each of its keys (meta, needs, incoming, events, suggestions). */
export async function removeLab(doc: DynamoDBDocumentClient, table: string, driveId: string, pks: Set<string>): Promise<number> {
  const found = new Map<string, { PK: string; SK: string }>();
  const add = (items: Record<string, unknown>[] | undefined) => {
    for (const it of items ?? []) found.set(`${String(it.PK)}|${String(it.SK)}`, { PK: String(it.PK), SK: String(it.SK) });
  };
  for (const index of [`DRIVE#${driveId}`, `FEED#${driveId}`]) {
    let start: Record<string, unknown> | undefined;
    do {
      const out = await doc.send(new QueryCommand({ TableName: table, IndexName: GSI1, KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': index }, ExclusiveStartKey: start }));
      add(out.Items);
      start = out.LastEvaluatedKey;
    } while (start);
  }
  await inBatches([...pks], 50, async (pk) => {
    let start: Record<string, unknown> | undefined;
    do {
      const out = await doc.send(new QueryCommand({ TableName: table, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': pk }, ProjectionExpression: 'PK, SK', ExclusiveStartKey: start }));
      add(out.Items);
      start = out.LastEvaluatedKey;
    } while (start);
  });
  const all = [...found.values()];
  const chunks: { PK: string; SK: string }[][] = [];
  for (let i = 0; i < all.length; i += 25) chunks.push(all.slice(i, i + 25));
  await inBatches(chunks, 10, async (chunk) => {
    let req: Record<string, { DeleteRequest: { Key: Record<string, string> } }[]> | undefined = { [table]: chunk.map((Key) => ({ DeleteRequest: { Key } })) };
    for (let attempt = 0; req && Object.keys(req).length && attempt < 6; attempt++) {
      const out = await doc.send(new BatchWriteCommand({ RequestItems: req }));
      req = out.UnprocessedItems as typeof req;
      if (req && Object.keys(req).length) await new Promise((r) => setTimeout(r, 50 * 2 ** attempt));
    }
  });
  return all.length;
}

/**
 * Keeps the public lab from being used to hammer the table: one run at a time, then `gapSeconds` of quiet after it ends
 * (labDone), and `perHour` runs in any clock hour. A run that never reports back frees the lab after 90 seconds anyway.
 * Each is a single conditional write, so two presses at once can't both pass.
 */
export async function labGate(doc: DynamoDBDocumentClient, table: string, opts: { now?: Date; perHour?: number } = {}): Promise<void> {
  const now = opts.now ?? new Date();
  const hour = now.toISOString().slice(0, 13);
  try {
    await doc.send(
      new UpdateCommand({
        TableName: table,
        Key: { PK: 'LAB#GATE', SK: 'LAST' },
        UpdateExpression: 'SET busyUntil = :until, kind = :k',
        ConditionExpression: 'attribute_not_exists(busyUntil) OR busyUntil < :now',
        ExpressionAttributeValues: { ':now': now.toISOString(), ':until': new Date(now.getTime() + 90_000).toISOString(), ':k': 'lab-gate' },
      }),
    );
  } catch (e) {
    if ((e as { name?: string }).name === 'ConditionalCheckFailedException') {
      throw new RazaiError('BUSY_RETRY', 'Someone else is running the lab right now. Try again in half a minute.');
    }
    throw e;
  }
  try {
    await doc.send(
      new UpdateCommand({
        TableName: table,
        Key: { PK: 'LAB#GATE', SK: `HOUR#${hour}` },
        UpdateExpression: 'ADD runs :one SET kind = :k, #ttl = :ttl',
        ConditionExpression: 'attribute_not_exists(runs) OR runs < :max',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':max': opts.perHour ?? 60, ':k': 'lab-gate', ':ttl': Math.floor(now.getTime() / 1000) + 2 * 3600 },
      }),
    );
  } catch (e) {
    if ((e as { name?: string }).name === 'ConditionalCheckFailedException') {
      throw new RazaiError('BUSY_RETRY', 'The lab has run a lot this hour. Try again after the hour turns.');
    }
    throw e;
  }
}

/** A run finished (or failed): the lab opens again `gapSeconds` from now. */
export async function labDone(doc: DynamoDBDocumentClient, table: string, opts: { now?: Date; gapSeconds?: number } = {}): Promise<void> {
  const now = opts.now ?? new Date();
  await doc.send(
    new UpdateCommand({
      TableName: table,
      Key: { PK: 'LAB#GATE', SK: 'LAST' },
      UpdateExpression: 'SET busyUntil = :until',
      ExpressionAttributeValues: { ':until': new Date(now.getTime() + (opts.gapSeconds ?? 15) * 1000).toISOString() },
    }),
  );
}

async function waitFor<T>(read: () => Promise<T[]>, timeoutMs: number): Promise<T[]> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const got = await read();
    if (got.length || Date.now() >= until) return got;
    await new Promise((r) => setTimeout(r, 120));
  }
}

async function inBatches<T>(xs: T[], size: number, f: (x: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < xs.length; i += size) await Promise.all(xs.slice(i, i + size).map(f));
}

function ms(started: number): number {
  return Math.round(performance.now() - started);
}
