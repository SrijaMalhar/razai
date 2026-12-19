import { randomUUID } from 'node:crypto';
import {
  DynamoDBDocumentClient,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { RazaiError, type RazaiErrorCode } from './errors.js';
import { GSI1, K, strip } from './keys.js';
import { CUSTODY_STEPS, sealOf, verifyCustody, type CustodyCheck } from './custody.js';
import { driveRoot, proofFor, publicSteps } from './proof.js';
import { hashCode, newDeliveryCode, newDonationCode, normalizeDonationCode, shortId } from './codes.js';
import { roadKm, roadKmEstimate, roadMinutes } from './geo.js';
import { scoreNeed, type Forecast } from './priority.js';
import type {
  Bundle,
  CollectionPoint,
  Donation,
  DonationStage,
  DonationView,
  DriveTotals,
  EventType,
  Incoming,
  Item,
  LedgerEvent,
  Need,
  Profile,
  RedirectSuggestion,
  Shelter,
  Snapshot,
  Volunteer,
} from './types.js';
import { ITEMS } from './types.js';
import type { NeedChange } from './voice.js';

/** A donation is one stack from one donor; the desk logs at most 50 bundles at a time. */
export const MAX_DONATION_BUNDLES = 50;

type TxItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];

/** Something that can wake us up when a hold runs out. EventBridge Scheduler in the cloud, a timer locally. */
export interface HoldScheduler {
  scheduleHoldExpiry(bundleId: string, at: string): Promise<void>;
  cancelHoldExpiry(bundleId: string): Promise<void>;
}

export interface PendingVoice {
  id: string;
  chatId: string;
  userId: string;
  shelterId: string;
  changes: NeedChange[];
  transcript: string;
  source: 'model' | 'keywords';
}

export interface LedgerOptions {
  doc: DynamoDBDocumentClient;
  table: string;
  driveId?: string;
  now?: () => Date;
  holdMinutes?: number;
  scheduler?: HoldScheduler;
  forecasts?: () => Record<string, Forecast | undefined>;
  /** Max attempts when DynamoDB reports a transaction conflict (two writers on the same item at once). */
  maxConflictRetries?: number;
}

interface TxPart {
  item: TxItem;
  /** What a failed condition on this part means for the caller. */
  onConditionFail?: RazaiErrorCode | 'IDEMPOTENT_REPLAY';
  label: string;
}

const IDEM_TTL_SECONDS = 60 * 60 * 24;
const MAX_CODE_ATTEMPTS = 5;

export class Ledger {
  readonly driveId: string;
  private readonly doc: DynamoDBDocumentClient;
  private readonly table: string;
  private readonly nowFn: () => Date;
  private readonly holdMinutes: number;
  private readonly scheduler?: HoldScheduler;
  private readonly forecastsFn: () => Record<string, Forecast | undefined>;
  private readonly maxConflictRetries: number;

  constructor(opts: LedgerOptions) {
    this.doc = opts.doc;
    this.table = opts.table;
    this.driveId = opts.driveId ?? 'default';
    this.nowFn = opts.now ?? (() => new Date());
    this.holdMinutes = opts.holdMinutes ?? 20;
    this.scheduler = opts.scheduler;
    this.forecastsFn = opts.forecasts ?? (() => ({}));
    this.maxConflictRetries = opts.maxConflictRetries ?? 8;
  }

  /** A failed timer must not undo a committed write. The periodic sweep releases any hold a timer missed. */
  private async quietly(f: () => Promise<void> | undefined): Promise<void> {
    try {
      await f();
    } catch (e) {
      console.warn('[hold timer]', (e as Error).message);
    }
  }

  private now(): string {
    return this.nowFn().toISOString();
  }

  private plusMinutes(minutes: number): string {
    return new Date(this.nowFn().getTime() + minutes * 60_000).toISOString();
  }

  // ---------------------------------------------------------------- setup records

  async putShelter(s: Omit<Shelter, 'driveId'>): Promise<Shelter> {
    const shelter: Shelter = { ...s, driveId: this.driveId };
    await this.doc.send(
      new PutCommand({
        TableName: this.table,
        Item: { ...K.shelter(s.id), ...K.driveIndex(this.driveId, `SHELTER#${s.id}`), kind: 'shelter', ...shelter },
      }),
    );
    return shelter;
  }

  async putPoint(p: Omit<CollectionPoint, 'driveId'>): Promise<CollectionPoint> {
    const point: CollectionPoint = { ...p, driveId: this.driveId };
    await this.doc.send(
      new PutCommand({
        TableName: this.table,
        Item: { ...K.point(p.id), ...K.driveIndex(this.driveId, `POINT#${p.id}`), kind: 'point', ...point },
      }),
    );
    return point;
  }

  async volunteer(id: string): Promise<Volunteer | undefined> {
    return this.get<Volunteer>(K.volunteer(id));
  }

  /** A volunteer says whether they can ride now. Going off needs no run in hand, so nothing is left stranded. */
  async setAvailable(volunteerId: string, available: boolean): Promise<Volunteer> {
    try {
      const res = await this.doc.send(
        new UpdateCommand({
          TableName: this.table,
          Key: K.volunteer(volunteerId),
          UpdateExpression: 'SET available = :a, availableChangedAt = :now',
          ConditionExpression: available ? 'attribute_exists(PK)' : 'attribute_exists(PK) AND attribute_not_exists(activeBundleId)',
          ExpressionAttributeValues: { ':a': available, ':now': this.now() },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return strip<Volunteer>(res.Attributes ?? {});
    } catch (e) {
      if (isConditionalFail(e)) throw new RazaiError('VOLUNTEER_BUSY', 'Finish or give back your run before going off for the night.');
      throw e;
    }
  }

  async putVolunteer(v: Omit<Volunteer, 'driveId' | 'activeBundleId'>): Promise<Volunteer> {
    const volunteer: Volunteer = { ...v, driveId: this.driveId };
    await this.doc.send(
      new PutCommand({
        TableName: this.table,
        Item: { ...K.volunteer(v.id), ...K.driveIndex(this.driveId, `VOL#${v.id}`), kind: 'volunteer', ...volunteer },
        // Never overwrite a volunteer who is mid-run.
        ConditionExpression: 'attribute_not_exists(PK) OR attribute_not_exists(activeBundleId)',
      }),
    );
    return volunteer;
  }

  /**
   * For the rush test's side-by-side only: the same taps, done the way a simple app does it. Read the bundle,
   * and if it looks free, write yourself in with no condition. Runs on throwaway copies under their own key
   * (never on real bundles, and the stream ignores them), which are deleted afterwards.
   * Returns, for each bundle, how many people were told they got it.
   */
  async naiveRace(runId: string, taps: { volunteerId: string; bundleId: string }[]): Promise<Map<string, number>> {
    const pk = `RACE#${runId}`;
    const ids = [...new Set(taps.map((t) => t.bundleId))];
    await Promise.all(ids.map((id) => this.doc.send(new PutCommand({ TableName: this.table, Item: { PK: pk, SK: `B#${id}`, kind: 'race-copy', state: 'AVAILABLE' } }))));
    const told = new Map<string, number>(ids.map((id) => [id, 0]));
    try {
      await Promise.all(
        taps.map(async ({ volunteerId, bundleId }) => {
          const key = { PK: pk, SK: `B#${bundleId}` };
          const seen = await this.doc.send(new GetCommand({ TableName: this.table, Key: key, ConsistentRead: true }));
          if (seen.Item?.state !== 'AVAILABLE') return;
          await this.doc.send(
            new UpdateCommand({
              TableName: this.table,
              Key: key,
              UpdateExpression: 'SET #state = :r, holderId = :v',
              ExpressionAttributeNames: { '#state': 'state' },
              ExpressionAttributeValues: { ':r': 'RESERVED', ':v': volunteerId },
            }),
          );
          told.set(bundleId, (told.get(bundleId) ?? 0) + 1);
        }),
      );
    } finally {
      await Promise.all(ids.map((id) => this.doc.send(new DeleteCommand({ TableName: this.table, Key: { PK: pk, SK: `B#${id}` } })).catch(() => undefined)));
    }
    return told;
  }

  /** Create the volunteer record on first use; never touches an existing one. */
  async ensureVolunteer(id: string, name: string): Promise<void> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.table,
          Item: { ...K.volunteer(id), ...K.driveIndex(this.driveId, `VOL#${id}`), kind: 'volunteer', id, driveId: this.driveId, name, seeded: false },
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
    } catch (e) {
      if (!isConditionalFail(e)) throw e;
    }
  }

  async getProfile(userId: string): Promise<Profile | undefined> {
    return this.get<Profile>(K.user(userId));
  }

  async putProfile(p: Profile): Promise<void> {
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { ...K.user(p.userId), kind: 'profile', ...p } }));
  }

  // ---------------------------------------------------------------- needs

  /**
   * Caretaker sets how many of an item the shelter still wants in total (including what is already on its way
   * or received). Optimistic locking on `version` means two caretakers editing at once can't overwrite each other.
   * Returns the need; a negative `remaining` means bundles already pledged now exceed the need.
   */
  async setNeed(args: { shelterId: string; item: Item; requested: number; actor: string; requestId?: string; via?: string }): Promise<Need> {
    const { shelterId, item, requested, actor } = args;
    if (!Number.isInteger(requested) || requested < 0 || requested > 5000) {
      throw new RazaiError('INVALID_INPUT', 'Requested quantity must be a whole number from 0 to 5000');
    }
    await this.mustGet<Shelter>(K.shelter(shelterId), 'Shelter');
    for (let attempt = 0; attempt < this.maxConflictRetries; attempt++) {
      const existing = await this.get<Need>(K.need(shelterId, item));
      const now = this.now();
      const pledged = existing?.pledged ?? 0;
      const received = existing?.received ?? 0;
      const need: Need = {
        shelterId,
        item,
        requested,
        pledged,
        received,
        remaining: requested - pledged - received,
        confirmedAt: now,
        updatedAt: now,
        version: (existing?.version ?? 0) + 1,
      };
      try {
        await this.transact(
          [
            {
              label: 'need',
              item: {
                Put: {
                  TableName: this.table,
                  Item: { ...K.need(shelterId, item), ...K.driveIndex(this.driveId, `NEED#${shelterId}#${item}`), kind: 'need', ...need },
                  ConditionExpression: existing ? 'version = :v' : 'attribute_not_exists(PK)',
                  ExpressionAttributeValues: existing ? { ':v': existing.version } : undefined,
                },
              },
              onConditionFail: 'STALE_WRITE',
            },
            this.eventPart({ type: 'NEED_SET', actor, shelterId, item, qty: requested, detail: `was ${existing?.requested ?? 0}${args.via ? `, ${args.via}` : ''}` }),
          ],
          args.requestId ? { key: `setNeed:${args.requestId}`, result: need } : undefined,
        );
        return need;
      } catch (e) {
        // Someone else changed the need between our read and write (a claim, a delivery, another caretaker). Re-read and retry.
        if (e instanceof RazaiError && e.code === 'STALE_WRITE') continue;
        if (e instanceof IdempotentReplay) return e.result as Need;
        throw e;
      }
    }
    throw new RazaiError('BUSY_RETRY', 'The need kept changing while saving. Try again.');
  }

  /** One-tap "yes, still need this" from the caretaker. Refreshes freshness without changing quantities. */
  async reconfirmNeed(args: { shelterId: string; item: Item; actor: string }): Promise<Need> {
    const now = this.now();
    try {
      const res = await this.doc.send(
        new UpdateCommand({
          TableName: this.table,
          Key: K.need(args.shelterId, args.item),
          UpdateExpression: 'SET confirmedAt = :now',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: { ':now': now },
          ReturnValues: 'ALL_NEW',
        }),
      );
      await this.putEvent({ type: 'NEED_RECONFIRMED', actor: args.actor, shelterId: args.shelterId, item: args.item });
      return strip<Need>(res.Attributes ?? {});
    } catch (e) {
      if (isConditionalFail(e)) throw new RazaiError('NOT_FOUND', 'That shelter has not asked for this item');
      throw e;
    }
  }

  // ---------------------------------------------------------------- intake

  async logBundle(args: {
    id?: string;
    pointId: string;
    item: Item;
    qty: number;
    actor: string;
    donorEmail?: string;
    /** The donation this bundle belongs to (see openDonation), so the donor can follow it with their code. */
    donationCode?: string;
    seeded?: boolean;
    requestId?: string;
  }): Promise<Bundle> {
    if (!ITEMS.includes(args.item)) throw new RazaiError('INVALID_INPUT', `Unknown item ${args.item}`);
    if (!Number.isInteger(args.qty) || args.qty < 1 || args.qty > 200) {
      throw new RazaiError('INVALID_INPUT', 'A bundle holds 1 to 200 items');
    }
    if (args.donorEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args.donorEmail)) {
      throw new RazaiError('INVALID_INPUT', 'Donor email does not look right');
    }
    await this.mustGet<CollectionPoint>(K.point(args.pointId), 'Collection point');
    if (args.donationCode) await this.mustGet<Donation>(K.donation(args.donationCode), 'Donation');
    const now = this.now();
    const bundle: Bundle = {
      id: args.id ?? shortId('B'),
      driveId: this.driveId,
      pointId: args.pointId,
      item: args.item,
      qty: args.qty,
      state: 'AVAILABLE',
      donorEmail: args.donorEmail,
      createdAt: now,
      version: 1,
      seeded: args.seeded ?? false,
    };
    try {
      await this.transact(
        this.sealed(bundle, [
          {
            label: 'bundle',
            item: {
              Put: {
                TableName: this.table,
                Item: { ...K.bundle(bundle.id), ...K.driveIndex(this.driveId, `BUNDLE#${bundle.id}`), kind: 'bundle', ...bundle },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            onConditionFail: 'INVALID_INPUT',
          },
          {
            label: 'totals',
            item: {
              Update: {
                TableName: this.table,
                Key: K.totals(this.driveId),
                UpdateExpression: 'SET kind = :kind, driveId = :d, GSI1PK = :gpk, GSI1SK = :gsk, donated.#item = if_not_exists(donated.#item, :zero) + :q',
                ExpressionAttributeNames: { '#item': args.item },
                ExpressionAttributeValues: {
                  ':kind': 'totals',
                  ':d': this.driveId,
                  ':gpk': `DRIVE#${this.driveId}`,
                  ':gsk': 'TOTALS',
                  ':zero': 0,
                  ':q': args.qty,
                },
                // The donated map must exist before a nested SET works.
                ConditionExpression: 'attribute_exists(donated)',
              },
            },
            onConditionFail: 'NOT_FOUND',
          },
          this.eventPart({ type: 'BUNDLE_LOGGED', actor: args.actor, bundleId: bundle.id, item: bundle.item, qty: bundle.qty }),
          ...(args.donationCode
            ? [
                {
                  label: 'donation',
                  item: {
                    Update: {
                      TableName: this.table,
                      Key: K.donation(args.donationCode),
                      UpdateExpression: 'SET bundleIds = list_append(bundleIds, :b)',
                      ConditionExpression: 'attribute_exists(PK) AND size(bundleIds) < :max',
                      ExpressionAttributeValues: { ':b': [bundle.id], ':max': MAX_DONATION_BUNDLES },
                    },
                  },
                  onConditionFail: 'BAD_STATE' as const,
                },
              ]
            : []),
        ]),
        args.requestId ? { key: `logBundle:${args.requestId}`, result: bundle } : undefined,
      );
    } catch (e) {
      if (e instanceof IdempotentReplay) return e.result as Bundle;
      if (e instanceof RazaiError && e.code === 'BAD_STATE') {
        throw new RazaiError('BAD_STATE', `One donation holds up to ${MAX_DONATION_BUNDLES} bundles. Log the rest as a new donation.`);
      }
      if (e instanceof RazaiError && e.code === 'NOT_FOUND') {
        await this.ensureTotals();
        return this.logBundle({ ...args, id: bundle.id });
      }
      if (e instanceof RazaiError && e.code === 'INVALID_INPUT') throw new RazaiError('INVALID_INPUT', `Bundle ${bundle.id} already exists`);
      throw e;
    }
    return bundle;
  }

  // ---------------------------------------------------------------- donations a donor can follow

  /**
   * Start a donation at the desk: returns the code the donor keeps. Bundles join it through logBundle's
   * donationCode, inside the same transaction that logs them, so the donor never sees a bundle the ledger doesn't have.
   */
  async openDonation(args: { pointId: string; code?: string; seeded?: boolean }): Promise<Donation> {
    await this.mustGet<CollectionPoint>(K.point(args.pointId), 'Collection point');
    for (let attempt = 0; attempt < 3; attempt++) {
      const donation: Donation = {
        code: args.code ?? newDonationCode(),
        driveId: this.driveId,
        pointId: args.pointId,
        bundleIds: [],
        createdAt: this.now(),
        seeded: args.seeded ?? false,
      };
      try {
        await this.doc.send(
          new PutCommand({
            TableName: this.table,
            Item: { ...K.donation(donation.code), kind: 'donation', ...donation },
            ConditionExpression: 'attribute_not_exists(PK)',
          }),
        );
        return donation;
      } catch (e) {
        if (!isConditionalFail(e)) throw e;
        if (args.code) return (await this.get<Donation>(K.donation(args.code)))!;
      }
    }
    throw new RazaiError('BUSY_RETRY', 'Could not make a donation code. Try again.');
  }

  /**
   * What a donor sees for their code. Public, so it says only where each bundle is: the desk, the shelter's name
   * once a volunteer has claimed it, and the times. Never who is carrying it, who confirmed it, or any email.
   */
  async trackDonation(typed: string): Promise<DonationView> {
    const code = normalizeDonationCode(typed);
    const donation = code ? await this.get<Donation>(K.donation(code)) : undefined;
    if (!donation) throw new RazaiError('NOT_FOUND', 'No donation has that code. Check it against the slip from the desk.');
    const bundles = (await Promise.all(donation.bundleIds.map((id) => this.get<Bundle>(K.bundle(id))))).filter((b): b is Bundle => !!b);
    const shelterIds = [...new Set(bundles.map((b) => b.shelterId).filter((id): id is string => !!id))];
    const shelters = new Map((await Promise.all(shelterIds.map((id) => this.get<Shelter>(K.shelter(id))))).filter((s): s is Shelter => !!s).map((s) => [s.id, s.name]));
    const point = await this.get<CollectionPoint>(K.point(donation.pointId));
    const histories = new Map(await Promise.all(bundles.map(async (b) => [b.id, await this.bundleHistory(b.id)] as const)));
    const custody = new Map(bundles.map((b) => [b.id, verifyCustody(b, histories.get(b.id)!)] as const));
    // The root covers the whole drive, so a donor's bundles can be shown to sit inside the same root as everyone's.
    const all = (await this.snapshot()).bundles;
    const stage: Record<Bundle['state'], DonationStage> = {
      AVAILABLE: 'AT_DESK',
      RESERVED: 'CLAIMED',
      IN_TRANSIT: 'ON_THE_WAY',
      HANDED_OVER: 'HANDED_OVER',
      VERIFIED: 'DELIVERED',
    };
    return {
      code: donation.code,
      loggedAt: donation.createdAt,
      point: point?.name ?? 'Collection desk',
      seeded: donation.seeded,
      bundles: bundles.map((b) => ({
        id: b.id,
        item: b.item,
        qty: b.qty,
        stage: stage[b.state],
        shelter: b.shelterId ? shelters.get(b.shelterId) : undefined,
        pickedUpAt: b.state === 'AVAILABLE' || b.state === 'RESERVED' ? undefined : b.pickedUpAt,
        deliveredAt: b.state === 'VERIFIED' ? b.verifiedAt : undefined,
        custody: (({ steps, intact, seal, unsealed }) => ({ steps, intact, seal, unsealed }))(custody.get(b.id)!),
        chain: publicSteps(histories.get(b.id)!),
        proof: proofFor(all, b.id),
      })),
      root: driveRoot(all),
    };
  }

  private async ensureTotals(): Promise<void> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.table,
          Item: { ...K.totals(this.driveId), ...K.driveIndex(this.driveId, 'TOTALS'), kind: 'totals', driveId: this.driveId, donated: {} },
          ConditionExpression: 'attribute_not_exists(PK)',
        }),
      );
    } catch (e) {
      if (!isConditionalFail(e)) throw e;
    }
  }

  // ---------------------------------------------------------------- claim

  /**
   * The core guarantee. One DynamoDB transaction does all of this or none of it:
   *  - bundle goes AVAILABLE -> RESERVED (fails if anyone else got there first)
   *  - shelter's remaining need drops by the bundle size (fails if that would over-fill it)
   *  - volunteer takes the run (fails if they already have one)
   *  - the shelter's caretaker gets the one-time code
   *  - an event is written, and the request id is remembered so a retried tap returns the same answer
   */
  async claim(args: { bundleId: string; shelterId: string; volunteerId: string; requestId: string }): Promise<{
    bundle: Bundle;
    shelterId: string;
    holdExpiresAt: string;
  }> {
    const { bundleId, shelterId, volunteerId, requestId } = args;
    if (!requestId) throw new RazaiError('INVALID_INPUT', 'requestId is required');
    const replay = await this.get<{ result: unknown }>(K.idem(`claim:${requestId}`));
    if (replay) return replay.result as { bundle: Bundle; shelterId: string; holdExpiresAt: string };

    let bundle = await this.mustGet<Bundle>(K.bundle(bundleId), 'Bundle');
    const volunteer = await this.mustGet<Volunteer>(K.volunteer(volunteerId), 'Volunteer');
    await this.mustGet<Shelter>(K.shelter(shelterId), 'Shelter');
    if (bundle.state !== 'AVAILABLE') {
      // Seen as taken before writing anything. `stage` tells the lab which taps the transaction itself stopped.
      throw new RazaiError('BUNDLE_TAKEN', takenMessage(bundle), { holderId: bundle.holderId, state: bundle.state, stage: 'read' });
    }

    for (let attempt = 0; ; attempt++) {
      const now = this.now();
      const holdExpiresAt = this.plusMinutes(this.holdMinutes);
      const code = newDeliveryCode();
      const reserved: Bundle = {
        ...bundle,
        state: 'RESERVED',
        holderId: volunteerId,
        shelterId,
        reservedAt: now,
        holdExpiresAt,
        codeHash: code.hash,
        codeSalt: code.salt,
        codeAttempts: 0,
        version: bundle.version + 1,
      };
      const result = { bundle: publicBundle(reserved), shelterId, holdExpiresAt };
      const incoming: Incoming = {
        shelterId,
        bundleId,
        item: bundle.item,
        qty: bundle.qty,
        volunteerId,
        volunteerName: volunteer.name,
        code: code.code,
        state: 'RESERVED',
        createdAt: now,
      };
      try {
        await this.transact(
          this.sealed(bundle, [
            {
              label: 'bundle',
              item: {
                Update: {
                  TableName: this.table,
                  Key: K.bundle(bundleId),
                  UpdateExpression:
                    'SET #state = :reserved, holderId = :v, shelterId = :s, reservedAt = :now, holdExpiresAt = :exp, codeHash = :h, codeSalt = :salt, codeAttempts = :zero, version = version + :one',
                  ConditionExpression: '#state = :available',
                  ExpressionAttributeNames: { '#state': 'state' },
                  ExpressionAttributeValues: {
                    ':reserved': 'RESERVED',
                    ':available': 'AVAILABLE',
                    ':v': volunteerId,
                    ':s': shelterId,
                    ':now': now,
                    ':exp': holdExpiresAt,
                    ':h': code.hash,
                    ':salt': code.salt,
                    ':zero': 0,
                    ':one': 1,
                  },
                  ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
                },
              },
              onConditionFail: 'BUNDLE_TAKEN',
            },
            {
              label: 'need',
              item: {
                Update: {
                  TableName: this.table,
                  Key: K.need(shelterId, bundle.item),
                  UpdateExpression: 'SET remaining = remaining - :q, pledged = pledged + :q, updatedAt = :now, version = version + :one',
                  ConditionExpression: 'attribute_exists(PK) AND remaining >= :q',
                  ExpressionAttributeValues: { ':q': bundle.qty, ':now': now, ':one': 1 },
                },
              },
              onConditionFail: 'NEED_FILLED',
            },
            {
              label: 'volunteer',
              item: {
                Update: {
                  TableName: this.table,
                  Key: K.volunteer(volunteerId),
                  UpdateExpression: 'SET activeBundleId = :b',
                  ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(activeBundleId)',
                  ExpressionAttributeValues: { ':b': bundleId },
                },
              },
              onConditionFail: 'VOLUNTEER_BUSY',
            },
            {
              label: 'incoming',
              item: {
                Put: {
                  TableName: this.table,
                  Item: { ...K.incoming(shelterId, bundleId), kind: 'incoming', ...incoming },
                },
              },
            },
            this.eventPart({ type: 'CLAIMED', actor: volunteerId, bundleId, shelterId, item: bundle.item, qty: bundle.qty }),
          ]),
          { key: `claim:${requestId}`, result },
        );
        await this.quietly(() => this.scheduler?.scheduleHoldExpiry(bundleId, holdExpiresAt));
        return result;
      } catch (e) {
        if (e instanceof IdempotentReplay) return e.result as typeof result;
        if (e instanceof ConflictRetry && attempt < this.maxConflictRetries) {
          await jitter(attempt);
          continue;
        }
        if (e instanceof ConflictRetry) throw new RazaiError('BUSY_RETRY', 'Lots of claims at once. Tap again.');
        if (e instanceof RazaiError && e.code === 'BUNDLE_TAKEN') {
          const current = (e.detail?.item as Bundle | undefined) ?? (await this.get<Bundle>(K.bundle(bundleId)));
          // Free again, but its seal moved on (it was claimed and released since we read it): try once more.
          if (current?.state === 'AVAILABLE' && attempt < this.maxConflictRetries) {
            bundle = (await this.get<Bundle>(K.bundle(bundleId))) ?? bundle;
            continue;
          }
          throw new RazaiError('BUNDLE_TAKEN', current ? takenMessage(current) : 'Bundle was just taken', {
            holderId: current?.holderId,
            state: current?.state,
            stage: 'transaction',
          });
        }
        if (e instanceof RazaiError && e.code === 'NEED_FILLED') {
          throw new RazaiError('NEED_FILLED', 'That shelter no longer needs a bundle this size. Pick another run.');
        }
        if (e instanceof RazaiError && e.code === 'VOLUNTEER_BUSY') {
          throw new RazaiError('VOLUNTEER_BUSY', 'You already have a run. Finish or release it first.');
        }
        throw e;
      }
    }
  }

  // ---------------------------------------------------------------- release / expiry

  /**
   * Put a reserved bundle back. Used when a hold runs out (reason EXPIRED) or a volunteer cancels (RELEASED).
   * Safe to call twice or late: if the bundle has moved on, nothing happens.
   */
  async release(args: { bundleId: string; reason: 'EXPIRED' | 'RELEASED'; actor: string }): Promise<boolean> {
    for (let attempt = 0; attempt <= this.maxConflictRetries; attempt++) {
      const bundle = await this.get<Bundle>(K.bundle(args.bundleId));
      if (!bundle || bundle.state !== 'RESERVED' || !bundle.holderId || !bundle.shelterId) return false;
      const now = this.now();
      if (args.reason === 'EXPIRED' && bundle.holdExpiresAt && bundle.holdExpiresAt > now) return false;
      if (args.reason === 'RELEASED' && args.actor !== bundle.holderId && args.actor !== 'coordinator') {
        throw new RazaiError('NOT_HOLDER', 'Only the volunteer holding this bundle can release it');
      }
      try {
        await this.transact(this.sealed(bundle, [
          {
            label: 'bundle',
            item: {
              Update: {
                TableName: this.table,
                Key: K.bundle(bundle.id),
                UpdateExpression:
                  'SET #state = :available, version = version + :one REMOVE holderId, shelterId, holdExpiresAt, holdWarnedAt, reservedAt, codeHash, codeSalt, codeAttempts',
                ConditionExpression: '#state = :reserved AND holderId = :v AND version = :ver',
                ExpressionAttributeNames: { '#state': 'state' },
                ExpressionAttributeValues: {
                  ':available': 'AVAILABLE',
                  ':reserved': 'RESERVED',
                  ':v': bundle.holderId,
                  ':ver': bundle.version,
                  ':one': 1,
                },
              },
            },
            onConditionFail: 'STALE_WRITE',
          },
          this.needDelta(bundle.shelterId, bundle.item, { remaining: bundle.qty, pledged: -bundle.qty }),
          this.freeVolunteer(bundle.holderId, bundle.id),
          { label: 'incoming', item: { Delete: { TableName: this.table, Key: K.incoming(bundle.shelterId, bundle.id) } } },
          this.eventPart({
            type: args.reason === 'EXPIRED' ? 'HOLD_EXPIRED' : 'RELEASED',
            actor: args.actor,
            bundleId: bundle.id,
            shelterId: bundle.shelterId,
            item: bundle.item,
            qty: bundle.qty,
          }),
        ]));
        if (args.reason === 'RELEASED') await this.quietly(() => this.scheduler?.cancelHoldExpiry(bundle.id));
        return true;
      } catch (e) {
        if ((e instanceof RazaiError && e.code === 'STALE_WRITE') || e instanceof ConflictRetry) {
          await jitter(attempt);
          continue;
        }
        throw e;
      }
    }
    return false;
  }

  /** Release every hold that has run out. The scheduler calls release() per bundle; this is the safety net. */
  async sweepExpiredHolds(): Promise<number> {
    const snap = await this.snapshot();
    const now = this.now();
    let n = 0;
    for (const b of snap.bundles) {
      if (b.state === 'RESERVED' && b.holdExpiresAt && b.holdExpiresAt <= now) {
        if (await this.release({ bundleId: b.id, reason: 'EXPIRED', actor: 'system' })) n++;
      }
    }
    return n;
  }

  /**
   * Holds that end within the next few minutes and whose holder hasn't been warned yet. Each is marked as warned
   * in the same write (conditional on it still being that hold), so a warning goes out once per hold even if two
   * sweeps overlap.
   */
  async holdsEndingSoon(withinMinutes: number): Promise<Bundle[]> {
    const snap = await this.snapshot();
    const now = this.now();
    const until = this.plusMinutes(withinMinutes);
    const out: Bundle[] = [];
    for (const b of snap.bundles) {
      if (b.state !== 'RESERVED' || !b.holdExpiresAt || b.holdExpiresAt <= now || b.holdExpiresAt > until || b.holdWarnedAt) continue;
      try {
        await this.doc.send(
          new UpdateCommand({
            TableName: this.table,
            Key: K.bundle(b.id),
            UpdateExpression: 'SET holdWarnedAt = :now',
            ConditionExpression: '#state = :reserved AND holdExpiresAt = :exp AND attribute_not_exists(holdWarnedAt)',
            ExpressionAttributeNames: { '#state': 'state' },
            ExpressionAttributeValues: { ':now': now, ':reserved': 'RESERVED', ':exp': b.holdExpiresAt },
          }),
        );
        out.push(b);
      } catch (e) {
        if (!isConditionalFail(e)) throw e;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- pickup and delivery

  /** Volunteer scans the bundle's QR label at the collection point. The scanned id must match the claimed bundle. */
  async pickup(args: { bundleId: string; scannedId: string; volunteerId: string; requestId: string }): Promise<Bundle> {
    // A typed label counts with or without the dash, spaces or capitals: "b 7kq2" is B-7KQ2.
    const plain = (id: string) => id.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (plain(args.scannedId) !== plain(args.bundleId)) {
      throw new RazaiError('INVALID_INPUT', `This label is ${args.scannedId}, but your run is ${args.bundleId}`);
    }
    const bundle = await this.mustGet<Bundle>(K.bundle(args.bundleId), 'Bundle');
    if (bundle.state !== 'RESERVED') {
      if (bundle.state === 'IN_TRANSIT' && bundle.holderId === args.volunteerId) return publicBundle(bundle);
      throw new RazaiError('BAD_STATE', 'This bundle is not waiting for pickup');
    }
    if (bundle.holderId !== args.volunteerId) throw new RazaiError('NOT_HOLDER', 'This bundle is reserved for someone else');
    const shelter = await this.mustGet<Shelter>(K.shelter(bundle.shelterId!), 'Shelter');
    const point = await this.mustGet<CollectionPoint>(K.point(bundle.pointId), 'Collection point');
    const now = this.now();
    const ride = roadMinutes(point, shelter);
    // The caretaker sees the estimate; the coordinator is only asked to check in 20 minutes after it.
    const etaAt = this.plusMinutes(ride);
    const expectedBy = this.plusMinutes(ride + 20);
    const updated: Bundle = { ...bundle, state: 'IN_TRANSIT', pickedUpAt: now, expectedBy, holdExpiresAt: undefined, version: bundle.version + 1 };
    try {
      await this.transact(
        this.sealed(bundle, [
          {
            label: 'bundle',
            item: {
              Update: {
                TableName: this.table,
                Key: K.bundle(bundle.id),
                UpdateExpression: 'SET #state = :transit, pickedUpAt = :now, expectedBy = :by, version = version + :one REMOVE holdExpiresAt',
                ConditionExpression: '#state = :reserved AND holderId = :v',
                ExpressionAttributeNames: { '#state': 'state' },
                ExpressionAttributeValues: {
                  ':transit': 'IN_TRANSIT',
                  ':reserved': 'RESERVED',
                  ':v': args.volunteerId,
                  ':now': now,
                  ':by': expectedBy,
                  ':one': 1,
                },
              },
            },
            onConditionFail: 'BAD_STATE',
          },
          this.incomingState(bundle.shelterId!, bundle.id, 'IN_TRANSIT', etaAt),
          this.eventPart({ type: 'PICKED_UP', actor: args.volunteerId, bundleId: bundle.id, shelterId: bundle.shelterId, item: bundle.item, qty: bundle.qty }),
        ]),
        { key: `pickup:${args.requestId}`, result: publicBundle(updated) },
      );
    } catch (e) {
      if (e instanceof IdempotentReplay) return e.result as Bundle;
      throw e;
    }
    await this.quietly(() => this.scheduler?.cancelHoldExpiry(bundle.id));
    return publicBundle(updated);
  }

  /** Volunteer types the 4-digit code the caretaker reads out. Five wrong tries lock the code; the caretaker can still confirm. */
  async verifyWithCode(args: { bundleId: string; volunteerId: string; code: string; requestId: string }): Promise<Bundle> {
    const prior = await this.get<{ result: unknown }>(K.idem(`verify:${args.requestId}`));
    if (prior) return prior.result as Bundle;
    const bundle = await this.mustGet<Bundle>(K.bundle(args.bundleId), 'Bundle');
    if (bundle.state === 'VERIFIED') throw new RazaiError('BAD_STATE', 'Already verified');
    if (bundle.state !== 'IN_TRANSIT') throw new RazaiError('BAD_STATE', 'Scan the bundle at pickup before delivering it');
    if (bundle.holderId !== args.volunteerId) throw new RazaiError('NOT_HOLDER', 'This run belongs to another volunteer');
    if ((bundle.codeAttempts ?? 0) >= MAX_CODE_ATTEMPTS) {
      throw new RazaiError('TOO_MANY_ATTEMPTS', 'Too many wrong codes. Ask the caretaker to confirm receipt in their portal.');
    }
    if (!bundle.codeHash || !bundle.codeSalt || hashCode(args.code.trim(), bundle.codeSalt) !== bundle.codeHash) {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.table,
          Key: K.bundle(bundle.id),
          UpdateExpression: 'SET codeAttempts = if_not_exists(codeAttempts, :zero) + :one',
          ExpressionAttributeValues: { ':zero': 0, ':one': 1 },
        }),
      );
      const left = MAX_CODE_ATTEMPTS - (bundle.codeAttempts ?? 0) - 1;
      throw new RazaiError('BAD_CODE', `That code doesn't match. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
    }
    return this.markVerified(bundle, args.volunteerId, `verify:${args.requestId}`);
  }

  /** No code possible (caretaker busy, phone dead): volunteer hands over and is freed; the caretaker confirms later. */
  async handOver(args: { bundleId: string; volunteerId: string; requestId: string }): Promise<Bundle> {
    const bundle = await this.mustGet<Bundle>(K.bundle(args.bundleId), 'Bundle');
    if (bundle.state === 'HANDED_OVER' && bundle.holderId === args.volunteerId) return publicBundle(bundle);
    if (bundle.state !== 'IN_TRANSIT') throw new RazaiError('BAD_STATE', 'Only a bundle in transit can be handed over');
    if (bundle.holderId !== args.volunteerId) throw new RazaiError('NOT_HOLDER', 'This run belongs to another volunteer');
    const now = this.now();
    const updated: Bundle = { ...bundle, state: 'HANDED_OVER', handedOverAt: now, version: bundle.version + 1 };
    try {
      await this.transact(
        this.sealed(bundle, [
          {
            label: 'bundle',
            item: {
              Update: {
                TableName: this.table,
                Key: K.bundle(bundle.id),
                UpdateExpression: 'SET #state = :handed, handedOverAt = :now, version = version + :one',
                ConditionExpression: '#state = :transit AND holderId = :v',
                ExpressionAttributeNames: { '#state': 'state' },
                ExpressionAttributeValues: { ':handed': 'HANDED_OVER', ':transit': 'IN_TRANSIT', ':v': args.volunteerId, ':now': now, ':one': 1 },
              },
            },
            onConditionFail: 'BAD_STATE',
          },
          this.freeVolunteer(args.volunteerId, bundle.id),
          this.incomingState(bundle.shelterId!, bundle.id, 'HANDED_OVER'),
          this.eventPart({ type: 'HANDED_OVER', actor: args.volunteerId, bundleId: bundle.id, shelterId: bundle.shelterId, item: bundle.item, qty: bundle.qty }),
        ]),
        { key: `handover:${args.requestId}`, result: publicBundle(updated) },
      );
    } catch (e) {
      if (e instanceof IdempotentReplay) return e.result as Bundle;
      throw e;
    }
    return publicBundle(updated);
  }

  /** Caretaker confirms in their own portal that a bundle arrived. */
  async caretakerConfirm(args: { bundleId: string; shelterId: string; actor: string; requestId: string }): Promise<Bundle> {
    const prior = await this.get<{ result: unknown }>(K.idem(`confirm:${args.requestId}`));
    if (prior) return prior.result as Bundle;
    const bundle = await this.mustGet<Bundle>(K.bundle(args.bundleId), 'Bundle');
    if (bundle.shelterId !== args.shelterId) throw new RazaiError('NOT_HOLDER', 'This bundle is not coming to your shelter');
    if (bundle.state === 'VERIFIED') throw new RazaiError('BAD_STATE', 'Already verified');
    if (bundle.state !== 'IN_TRANSIT' && bundle.state !== 'HANDED_OVER') {
      throw new RazaiError('BAD_STATE', 'This bundle has not been picked up yet');
    }
    return this.markVerified(bundle, args.actor, `confirm:${args.requestId}`);
  }

  private async markVerified(bundle: Bundle, actor: string, idemKey: string): Promise<Bundle> {
    const now = this.now();
    const updated: Bundle = { ...bundle, state: 'VERIFIED', verifiedAt: now, version: bundle.version + 1 };
    const parts: TxPart[] = [
      {
        label: 'bundle',
        item: {
          Update: {
            TableName: this.table,
            Key: K.bundle(bundle.id),
            UpdateExpression: 'SET #state = :verified, verifiedAt = :now, version = version + :one REMOVE codeHash, codeSalt',
            // Conditioning on the state we read stops a double confirmation (volunteer code and caretaker tap at once).
            ConditionExpression: '#state = :was AND shelterId = :s',
            ExpressionAttributeNames: { '#state': 'state' },
            ExpressionAttributeValues: { ':verified': 'VERIFIED', ':was': bundle.state, ':s': bundle.shelterId, ':now': now, ':one': 1 },
          },
        },
        onConditionFail: 'BAD_STATE',
      },
      this.needDelta(bundle.shelterId!, bundle.item, { pledged: -bundle.qty, received: bundle.qty }),
      { label: 'incoming', item: { Delete: { TableName: this.table, Key: K.incoming(bundle.shelterId!, bundle.id) } } },
      this.eventPart({ type: 'VERIFIED', actor, bundleId: bundle.id, shelterId: bundle.shelterId, item: bundle.item, qty: bundle.qty }),
    ];
    if (bundle.state === 'IN_TRANSIT' && bundle.holderId) parts.push(this.freeVolunteer(bundle.holderId, bundle.id));
    try {
      await this.transact(this.sealed(bundle, parts), { key: idemKey, result: publicBundle(updated) });
    } catch (e) {
      if (e instanceof IdempotentReplay) return e.result as Bundle;
      if (e instanceof RazaiError && e.code === 'BAD_STATE') throw new RazaiError('BAD_STATE', 'Already verified');
      throw e;
    }
    return publicBundle(updated);
  }

  // ---------------------------------------------------------------- re-routing

  /**
   * After a need drops below what is already pledged, suggest a new destination for the most recent runs until
   * the surplus is covered. Suggestions only: the volunteer accepts with one tap, and the coordinator sees them.
   */
  async suggestRedirects(args: { shelterId: string; item: Item }): Promise<RedirectSuggestion[]> {
    const snap = await this.snapshot();
    const need = snap.needs.find((n) => n.shelterId === args.shelterId && n.item === args.item);
    if (!need || need.remaining >= 0) return [];
    // Surplus already covered by suggestions volunteers haven't answered yet doesn't need a second one.
    const openFor = new Set(
      snap.suggestions.filter((x) => x.fromShelterId === args.shelterId && x.status === 'OPEN').map((x) => x.bundleId),
    );
    let surplus = -need.remaining - snap.bundles.filter((b) => openFor.has(b.id) && b.item === args.item).reduce((t, b) => t + b.qty, 0);
    const shelterById = new Map(snap.shelters.map((s) => [s.id, s]));
    const pointById = new Map(snap.points.map((p) => [p.id, p]));
    const from = shelterById.get(args.shelterId);
    if (!from) return [];
    const forecasts = this.forecastsFn();
    const now = this.now();

    const candidates = snap.bundles
      .filter((b) => b.shelterId === args.shelterId && b.item === args.item && (b.state === 'RESERVED' || b.state === 'IN_TRANSIT'))
      // Runs that haven't left the collection point are the cheapest to change, so they go first; then the newest claims.
      .sort((a, b) => Number(a.state === 'IN_TRANSIT') - Number(b.state === 'IN_TRANSIT') || (b.reservedAt ?? '').localeCompare(a.reservedAt ?? ''));

    // Track room left at other shelters as we assign, so two redirects can't both target the last 10 spots.
    const room = new Map(snap.needs.filter((n) => n.item === args.item).map((n) => [n.shelterId, n.remaining]));
    const out: RedirectSuggestion[] = [];
    for (const b of candidates) {
      if (surplus <= 0) break;
      if (!b.holderId || openFor.has(b.id)) continue;
      const point = pointById.get(b.pointId);
      let best: { shelter: Shelter; score: number; extraKm: number; reasons: string[] } | undefined;
      for (const n of snap.needs) {
        if (n.item !== args.item || n.shelterId === args.shelterId) continue;
        if ((room.get(n.shelterId) ?? 0) < b.qty) continue;
        const shelter = shelterById.get(n.shelterId);
        if (!shelter) continue;
        const kmFromPlanned = roadKmEstimate(from, shelter);
        const extraKm = point ? roadKm(point, shelter) - roadKm(point, from) : kmFromPlanned;
        const p = scoreNeed({ shelter, need: n, now, forecast: forecasts[shelter.id], distanceKm: Math.max(0, kmFromPlanned) });
        if (!best || p.score > best.score) best = { shelter, score: p.score, extraKm, reasons: p.reasons };
      }
      if (!best) continue;
      room.set(best.shelter.id, (room.get(best.shelter.id) ?? 0) - b.qty);
      surplus -= b.qty;
      const suggestion: RedirectSuggestion = {
        volunteerId: b.holderId,
        bundleId: b.id,
        fromShelterId: args.shelterId,
        toShelterId: best.shelter.id,
        reason: `${from.name} no longer needs these. ${best.shelter.name}: ${best.reasons.slice(0, 2).join(', ')}.`,
        extraKm: Math.round(best.extraKm * 10) / 10,
        createdAt: now,
        status: 'OPEN',
      };
      await this.doc.send(
        new PutCommand({
          TableName: this.table,
          Item: {
            ...K.suggestion(b.holderId, b.id),
            ...K.driveIndex(this.driveId, `SUGGEST#${b.holderId}#${b.id}`),
            kind: 'suggestion',
            ...suggestion,
          },
        }),
      );
      await this.putEvent({
        type: 'REDIRECT_SUGGESTED',
        actor: 'system',
        bundleId: b.id,
        shelterId: best.shelter.id,
        item: b.item,
        qty: b.qty,
        detail: `from ${args.shelterId}`,
      });
      out.push(suggestion);
    }
    return out;
  }

  async acceptRedirect(args: { volunteerId: string; bundleId: string; requestId: string }): Promise<Bundle> {
    const prior = await this.get<{ result: unknown }>(K.idem(`redirect:${args.requestId}`));
    if (prior) return prior.result as Bundle;
    const suggestion = await this.mustGet<RedirectSuggestion>(K.suggestion(args.volunteerId, args.bundleId), 'Suggestion');
    if (suggestion.status !== 'OPEN') throw new RazaiError('BAD_STATE', 'This suggestion was already answered');
    const bundle = await this.mustGet<Bundle>(K.bundle(args.bundleId), 'Bundle');
    if (bundle.holderId !== args.volunteerId) throw new RazaiError('NOT_HOLDER', 'This run belongs to another volunteer');
    if (bundle.shelterId !== suggestion.fromShelterId) throw new RazaiError('BAD_STATE', 'This run has already changed');
    const volunteer = await this.mustGet<Volunteer>(K.volunteer(args.volunteerId), 'Volunteer');
    const now = this.now();
    const code = newDeliveryCode();
    const updated: Bundle = { ...bundle, shelterId: suggestion.toShelterId, codeHash: code.hash, codeSalt: code.salt, codeAttempts: 0, version: bundle.version + 1 };
    try {
      await this.transact(
        this.sealed(bundle, [
          {
            label: 'bundle',
            item: {
              Update: {
                TableName: this.table,
                Key: K.bundle(bundle.id),
                UpdateExpression: 'SET shelterId = :to, codeHash = :h, codeSalt = :salt, codeAttempts = :zero, version = version + :one',
                ConditionExpression: 'holderId = :v AND shelterId = :from AND (#state = :reserved OR #state = :transit)',
                ExpressionAttributeNames: { '#state': 'state' },
                ExpressionAttributeValues: {
                  ':to': suggestion.toShelterId,
                  ':from': suggestion.fromShelterId,
                  ':v': args.volunteerId,
                  ':h': code.hash,
                  ':salt': code.salt,
                  ':zero': 0,
                  ':one': 1,
                  ':reserved': 'RESERVED',
                  ':transit': 'IN_TRANSIT',
                },
              },
            },
            onConditionFail: 'BAD_STATE',
          },
          {
            label: 'oldNeed',
            item: {
              Update: {
                TableName: this.table,
                Key: K.need(suggestion.fromShelterId, bundle.item),
                UpdateExpression: 'SET remaining = remaining + :q, pledged = pledged - :q, updatedAt = :now, version = version + :one',
                // Only move it if the old shelter is still over-supplied by at least this bundle; otherwise it needs it again.
                ConditionExpression: 'attribute_exists(PK) AND remaining <= :negq',
                ExpressionAttributeValues: { ':q': bundle.qty, ':negq': -bundle.qty, ':now': now, ':one': 1 },
              },
            },
            onConditionFail: 'STALE_WRITE',
          },
          {
            label: 'newNeed',
            item: {
              Update: {
                TableName: this.table,
                Key: K.need(suggestion.toShelterId, bundle.item),
                UpdateExpression: 'SET remaining = remaining - :q, pledged = pledged + :q, updatedAt = :now, version = version + :one',
                ConditionExpression: 'attribute_exists(PK) AND remaining >= :q',
                ExpressionAttributeValues: { ':q': bundle.qty, ':now': now, ':one': 1 },
              },
            },
            onConditionFail: 'NEED_FILLED',
          },
          { label: 'oldIncoming', item: { Delete: { TableName: this.table, Key: K.incoming(suggestion.fromShelterId, bundle.id) } } },
          {
            label: 'newIncoming',
            item: {
              Put: {
                TableName: this.table,
                Item: {
                  ...K.incoming(suggestion.toShelterId, bundle.id),
                  kind: 'incoming',
                  shelterId: suggestion.toShelterId,
                  bundleId: bundle.id,
                  item: bundle.item,
                  qty: bundle.qty,
                  volunteerId: args.volunteerId,
                  volunteerName: volunteer.name,
                  code: code.code,
                  state: bundle.state,
                  createdAt: now,
                } satisfies Incoming & Record<string, unknown>,
              },
            },
          },
          {
            label: 'suggestion',
            item: {
              Update: {
                TableName: this.table,
                Key: K.suggestion(args.volunteerId, bundle.id),
                UpdateExpression: 'SET #status = :accepted',
                ConditionExpression: '#status = :open',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: { ':accepted': 'ACCEPTED', ':open': 'OPEN' },
              },
            },
            onConditionFail: 'BAD_STATE',
          },
          this.eventPart({
            type: 'REDIRECT_ACCEPTED',
            actor: args.volunteerId,
            bundleId: bundle.id,
            shelterId: suggestion.toShelterId,
            item: bundle.item,
            qty: bundle.qty,
            detail: `from ${suggestion.fromShelterId}`,
          }),
        ]),
        { key: `redirect:${args.requestId}`, result: publicBundle(updated) },
      );
    } catch (e) {
      if (e instanceof IdempotentReplay) return e.result as Bundle;
      if (e instanceof RazaiError && e.code === 'NEED_FILLED') {
        throw new RazaiError('NEED_FILLED', 'That shelter filled up in the meantime. Ask the coordinator for a new destination.');
      }
      if (e instanceof RazaiError && e.code === 'STALE_WRITE') {
        await this.declineRedirect({ volunteerId: args.volunteerId, bundleId: args.bundleId }).catch(() => undefined);
        throw new RazaiError('BAD_STATE', `${suggestion.fromShelterId} needs these again. Keep going to your original shelter.`);
      }
      throw e;
    }
    return publicBundle(updated);
  }

  async declineRedirect(args: { volunteerId: string; bundleId: string }): Promise<void> {
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.table,
          Key: K.suggestion(args.volunteerId, args.bundleId),
          UpdateExpression: 'SET #status = :declined',
          ConditionExpression: '#status = :open',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':declined': 'DECLINED', ':open': 'OPEN' },
        }),
      );
    } catch (e) {
      if (isConditionalFail(e)) throw new RazaiError('BAD_STATE', 'This suggestion was already answered');
      throw e;
    }
    await this.putEvent({ type: 'REDIRECT_DECLINED', actor: args.volunteerId, bundleId: args.bundleId });
  }

  // ---------------------------------------------------------------- reads

  async snapshot(): Promise<Snapshot> {
    const items: Record<string, unknown>[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const res = await this.doc.send(
        new QueryCommand({
          TableName: this.table,
          IndexName: GSI1,
          KeyConditionExpression: 'GSI1PK = :pk',
          ExpressionAttributeValues: { ':pk': `DRIVE#${this.driveId}` },
          ExclusiveStartKey,
        }),
      );
      items.push(...((res.Items ?? []) as Record<string, unknown>[]));
      ExclusiveStartKey = res.LastEvaluatedKey;
    } while (ExclusiveStartKey);

    const snap: Snapshot = {
      driveId: this.driveId,
      shelters: [],
      needs: [],
      points: [],
      volunteers: [],
      bundles: [],
      suggestions: [],
      totals: { driveId: this.driveId, donated: {} },
      takenAt: this.now(),
    };
    for (const it of items) {
      switch (it.kind) {
        case 'shelter': snap.shelters.push(strip(it)); break;
        case 'need': snap.needs.push(strip(it)); break;
        case 'point': snap.points.push(strip(it)); break;
        case 'volunteer': snap.volunteers.push(strip(it)); break;
        case 'bundle': snap.bundles.push(publicBundle(strip(it))); break;
        case 'suggestion': snap.suggestions.push(strip(it)); break;
        case 'totals': snap.totals = strip<DriveTotals>(it); break;
      }
    }
    return snap;
  }

  async events(limit = 50): Promise<LedgerEvent[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.table,
        IndexName: GSI1,
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': `FEED#${this.driveId}` },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return (res.Items ?? []).map((i) => strip<LedgerEvent>(i));
  }

  /** History of one bundle, oldest first. */
  async bundleHistory(bundleId: string): Promise<LedgerEvent[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :evt)',
        ExpressionAttributeValues: { ':pk': `BUNDLE#${bundleId}`, ':evt': 'EVT#' },
      }),
    );
    return (res.Items ?? []).map((i) => strip<LedgerEvent>(i));
  }

  /** Check one bundle's chain of custody against the bundle as it stands. */
  async custody(bundleId: string): Promise<CustodyCheck> {
    const bundle = await this.mustGet<Bundle>(K.bundle(bundleId), 'Bundle');
    return verifyCustody(bundle, await this.bundleHistory(bundleId));
  }

  /** Check every bundle in the drive. Reads each bundle's steps, ten at a time. */
  async auditCustody(): Promise<{ bundles: number; steps: number; unsealed: number; broken: CustodyCheck[]; checkedAt: string }> {
    const { bundles } = await this.snapshot();
    const checks: CustodyCheck[] = [];
    for (let i = 0; i < bundles.length; i += 10) {
      const chunk = bundles.slice(i, i + 10);
      checks.push(...(await Promise.all(chunk.map(async (b) => verifyCustody(b, await this.bundleHistory(b.id))))));
    }
    return {
      bundles: checks.length,
      steps: checks.reduce((n, c) => n + c.steps, 0),
      unsealed: checks.filter((c) => c.unsealed).length,
      broken: checks.filter((c) => !c.intact),
      checkedAt: this.now(),
    };
  }

  /** Runs heading to a shelter, with their one-time codes. Only the shelter's caretaker may call this. */
  async incomingFor(shelterId: string): Promise<Incoming[]> {
    const res = await this.doc.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)',
        ExpressionAttributeValues: { ':pk': `SHELTER#${shelterId}`, ':p': 'INCOMING#' },
      }),
    );
    return (res.Items ?? []).map((i) => strip<Incoming>(i));
  }

  // ---------------------------------------------------------------- Telegram link and voice notes

  /** A 6-character code, valid 15 minutes, that links one Telegram chat to this caretaker. */
  async createLinkCode(userId: string): Promise<{ code: string; expiresAt: string }> {
    const code = shortId('L').slice(2) + shortId('L').slice(2, 4);
    const expires = this.nowFn().getTime() + 15 * 60_000;
    await this.doc.send(
      new PutCommand({
        TableName: this.table,
        Item: { ...K.linkCode(code), kind: 'link', userId, ttl: Math.floor(expires / 1000), expiresAt: new Date(expires).toISOString() },
      }),
    );
    return { code, expiresAt: new Date(expires).toISOString() };
  }

  /** Use a link code once. Returns the linked profile, or undefined if the code is wrong or used. */
  async redeemLinkCode(code: string, chatId: string): Promise<Profile | undefined> {
    const key = K.linkCode(code.trim().toUpperCase());
    const link = await this.get<{ userId: string; expiresAt: string }>(key);
    if (!link || link.expiresAt < this.now()) return undefined;
    try {
      await this.doc.send(new DeleteCommand({ TableName: this.table, Key: key, ConditionExpression: 'attribute_exists(PK)' }));
    } catch (e) {
      if (isConditionalFail(e)) return undefined;
      throw e;
    }
    const profile = await this.getProfile(link.userId);
    if (!profile) return undefined;
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { ...K.telegram(chatId), kind: 'telegram', userId: link.userId, linkedAt: this.now() } }));
    await this.doc.send(new PutCommand({ TableName: this.table, Item: { ...K.telegramUser(link.userId), kind: 'telegramUser', chatId, linkedAt: this.now() } }));
    return profile;
  }

  /** The Telegram chat linked to this user, if they connected one. */
  async chatFor(userId: string): Promise<string | undefined> {
    return (await this.get<{ chatId: string }>(K.telegramUser(userId)))?.chatId;
  }

  async profileForChat(chatId: string): Promise<Profile | undefined> {
    const link = await this.get<{ userId: string }>(K.telegram(chatId));
    return link ? this.getProfile(link.userId) : undefined;
  }

  async savePendingVoice(p: PendingVoice): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.table,
        Item: { ...K.pendingVoice(p.id), kind: 'pendingVoice', ...p, ttl: Math.floor(this.nowFn().getTime() / 1000) + 30 * 60 },
      }),
    );
  }

  /** Take a pending change exactly once (a double tap on Confirm applies it once). */
  async takePendingVoice(id: string, chatId: string): Promise<PendingVoice | undefined> {
    try {
      const out = await this.doc.send(
        new DeleteCommand({
          TableName: this.table,
          Key: K.pendingVoice(id),
          ConditionExpression: 'attribute_exists(PK) AND chatId = :c',
          ExpressionAttributeValues: { ':c': chatId },
          ReturnValues: 'ALL_OLD',
        }),
      );
      return out.Attributes as PendingVoice | undefined;
    } catch (e) {
      if (isConditionalFail(e)) return undefined;
      throw e;
    }
  }

  /** Demo seed only: make one need look as if it was last confirmed hours ago, so the frost shows. */
  async backdateNeed(shelterId: string, item: Item, hoursAgo: number): Promise<void> {
    const at = new Date(this.nowFn().getTime() - hoursAgo * 3_600_000).toISOString();
    await this.doc.send(
      new UpdateCommand({
        TableName: this.table,
        Key: K.need(shelterId, item),
        UpdateExpression: 'SET confirmedAt = :at',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: { ':at': at },
      }),
    );
  }

  async shelterName(id: string): Promise<string | undefined> {
    return (await this.shelter(id))?.name;
  }

  async shelter(id: string): Promise<Shelter | undefined> {
    return this.get<Shelter>(K.shelter(id));
  }

  async pointName(id: string): Promise<string | undefined> {
    return (await this.get<CollectionPoint>(K.point(id)))?.name;
  }

  async volunteerName(id: string): Promise<string | undefined> {
    return (await this.get<Volunteer>(K.volunteer(id)))?.name;
  }

  async getBundle(id: string): Promise<Bundle | undefined> {
    const b = await this.get<Bundle>(K.bundle(id));
    return b ? publicBundle(b) : undefined;
  }

  /** Donor email for the delivery receipt. Never returned by snapshot or getBundle. */
  async donorEmailFor(bundleId: string): Promise<string | undefined> {
    return (await this.get<Bundle>(K.bundle(bundleId)))?.donorEmail;
  }

  // ---------------------------------------------------------------- internals

  private needDelta(shelterId: string, item: Item, d: { remaining?: number; pledged?: number; received?: number }): TxPart {
    const sets: string[] = ['updatedAt = :now', 'version = version + :one'];
    const values: Record<string, unknown> = { ':now': this.now(), ':one': 1 };
    for (const [k, v] of Object.entries(d)) {
      if (!v) continue;
      sets.push(`${k} = ${k} + :${k}`);
      values[`:${k}`] = v;
    }
    return {
      label: `need:${shelterId}:${item}`,
      item: {
        Update: {
          TableName: this.table,
          Key: K.need(shelterId, item),
          UpdateExpression: `SET ${sets.join(', ')}`,
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeValues: values,
        },
      },
      onConditionFail: 'NOT_FOUND',
    };
  }

  private freeVolunteer(volunteerId: string, bundleId: string): TxPart {
    return {
      label: 'volunteer',
      item: {
        Update: {
          TableName: this.table,
          Key: K.volunteer(volunteerId),
          UpdateExpression: 'REMOVE activeBundleId',
          ConditionExpression: 'activeBundleId = :b',
          ExpressionAttributeValues: { ':b': bundleId },
        },
      },
      onConditionFail: 'STALE_WRITE',
    };
  }

  private incomingState(shelterId: string, bundleId: string, state: string, etaAt?: string): TxPart {
    return {
      label: 'incoming',
      item: {
        Update: {
          TableName: this.table,
          Key: K.incoming(shelterId, bundleId),
          UpdateExpression: etaAt ? 'SET #state = :s, etaAt = :eta' : 'SET #state = :s',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#state': 'state' },
          ExpressionAttributeValues: etaAt ? { ':s': state, ':eta': etaAt } : { ':s': state },
        },
      },
      onConditionFail: 'STALE_WRITE',
    };
  }

  /**
   * Seal the custody step in these parts onto the bundle's chain (see custody.ts): the step records the seal
   * before it and its own; the bundle part stores the new seal and only applies if the bundle's seal is still
   * the one we read. Parts without a custody step for this bundle pass through unchanged.
   */
  private sealed(bundle: Pick<Bundle, 'id' | 'seal'>, parts: TxPart[]): TxPart[] {
    const bundlePart = parts.find((p) => p.label === 'bundle');
    const eventPart = parts.find((p) => {
      const it = p.item.Put?.Item as Partial<LedgerEvent> | undefined;
      return p.label === 'event' && it?.bundleId === bundle.id && (CUSTODY_STEPS as readonly string[]).includes(it.type ?? '');
    });
    if (!bundlePart || !eventPart) return parts;
    const step = eventPart.item.Put!.Item as LedgerEvent & Record<string, unknown>;
    const prev = bundle.seal ?? '';
    const seal = sealOf(prev, step);
    step.prev = prev;
    step.seal = seal;
    if (bundlePart.item.Put) {
      (bundlePart.item.Put.Item as Record<string, unknown>).seal = seal;
    } else if (bundlePart.item.Update) {
      const u = bundlePart.item.Update;
      u.UpdateExpression = u.UpdateExpression!.replace(/^SET /, 'SET seal = :sealNext, ');
      u.ConditionExpression = `(${u.ConditionExpression}) AND ${bundle.seal ? 'seal = :sealPrev' : 'attribute_not_exists(seal)'}`;
      u.ExpressionAttributeValues = { ...u.ExpressionAttributeValues, ':sealNext': seal, ...(bundle.seal ? { ':sealPrev': bundle.seal } : {}) };
    }
    return parts;
  }

  private eventPart(e: Omit<LedgerEvent, 'id' | 'driveId' | 'at'>): TxPart {
    const at = this.now();
    const id = randomUUID();
    const sk = `EVT#${at}#${id.slice(0, 8)}`;
    const event: LedgerEvent = { id, driveId: this.driveId, at, ...e };
    const pk = e.bundleId ? `BUNDLE#${e.bundleId}` : `SHELTER#${e.shelterId ?? 'none'}`;
    return {
      label: 'event',
      item: {
        Put: {
          TableName: this.table,
          Item: { PK: pk, SK: sk, ...K.feedIndex(this.driveId, `${at}#${id.slice(0, 8)}`), kind: 'event', ...stripUndefined(event) },
        },
      },
    };
  }

  private async putEvent(e: Omit<LedgerEvent, 'id' | 'driveId' | 'at'>): Promise<void> {
    const part = this.eventPart(e);
    await this.doc.send(new PutCommand(part.item.Put as ConstructorParameters<typeof PutCommand>[0]));
  }

  /**
   * Run a transaction. Failed conditions are mapped to domain errors using each part's `onConditionFail`.
   * When an idempotency record is given, it is written in the same transaction, so "did it happen" and
   * "remember that it happened" can never disagree.
   */
  private async transact(parts: TxPart[], idem?: { key: string; result: unknown }): Promise<void> {
    const all = [...parts];
    if (idem) {
      all.push({
        label: 'idem',
        item: {
          Put: {
            TableName: this.table,
            Item: { ...K.idem(idem.key), kind: 'idem', result: stripUndefinedDeep(idem.result), ttl: Math.floor(this.nowFn().getTime() / 1000) + IDEM_TTL_SECONDS },
            ConditionExpression: 'attribute_not_exists(PK)',
          },
        },
        onConditionFail: 'IDEMPOTENT_REPLAY',
      });
    }
    try {
      await this.doc.send(new TransactWriteCommand({ TransactItems: all.map((p) => stripTxUndefined(p.item)) }));
    } catch (e) {
      if (!(e instanceof TransactionCanceledException) && (e as { name?: string }).name !== 'TransactionCanceledException') throw e;
      const reasons = (e as TransactionCanceledException).CancellationReasons ?? [];
      // Replay wins over everything: if this request already ran, return what it returned.
      const idemIdx = all.findIndex((p) => p.onConditionFail === 'IDEMPOTENT_REPLAY');
      if (idemIdx >= 0 && reasons[idemIdx]?.Code === 'ConditionalCheckFailed' && idem) {
        const stored = await this.get<{ result: unknown }>(K.idem(idem.key));
        throw new IdempotentReplay(stored?.result);
      }
      for (let i = 0; i < reasons.length; i++) {
        const r = reasons[i];
        if (r?.Code === 'ConditionalCheckFailed') {
          const code = all[i]?.onConditionFail;
          if (code && code !== 'IDEMPOTENT_REPLAY') {
            throw new RazaiError(code, `${all[i]?.label} condition failed`, { item: r.Item ? unmarshallLoose(r.Item) : undefined });
          }
          throw new RazaiError('STALE_WRITE', `${all[i]?.label} condition failed`);
        }
      }
      // Another transaction on the same item, or DynamoDB throttling a hot item: both clear in moments, so retry.
      if (reasons.some((r) => r?.Code === 'TransactionConflict' || r?.Code === 'ThrottlingError')) throw new ConflictRetry();
      throw e;
    }
  }

  private async get<T>(key: { PK: string; SK: string }): Promise<T | undefined> {
    const res = await this.doc.send(new GetCommand({ TableName: this.table, Key: key, ConsistentRead: true }));
    return res.Item ? strip<T>(res.Item) : undefined;
  }

  private async mustGet<T>(key: { PK: string; SK: string }, what: string): Promise<T> {
    const v = await this.get<T>(key);
    if (!v) throw new RazaiError('NOT_FOUND', `${what} not found`);
    return v;
  }
}

class IdempotentReplay extends Error {
  constructor(public readonly result: unknown) {
    super('idempotent replay');
  }
}

class ConflictRetry extends Error {
  constructor() {
    super('transaction conflict');
  }
}

function takenMessage(b: Bundle): string {
  if (b.state === 'RESERVED') return 'Someone else reserved this bundle a moment ago';
  if (b.state === 'IN_TRANSIT') return 'This bundle is already on its way to a shelter';
  return 'This bundle has already been delivered';
}

/** Never leak the code hash, salt or donor email through general reads. */
export function publicBundle(b: Bundle): Bundle {
  const { codeHash: _h, codeSalt: _s, donorEmail, ...rest } = b;
  return { ...rest, ...(donorEmail ? { hasDonorEmail: true } : {}) } as Bundle;
}

function isConditionalFail(e: unknown): boolean {
  return (e as { name?: string })?.name === 'ConditionalCheckFailedException';
}

async function jitter(attempt: number): Promise<void> {
  const ms = Math.min(400, 15 * 2 ** attempt) * (0.5 + Math.random());
  await new Promise((r) => setTimeout(r, ms));
}

function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

function stripUndefinedDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripUndefinedDeep);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .map(([k, x]) => [k, stripUndefinedDeep(x)]),
    );
  }
  return v;
}

function stripTxUndefined(item: TxItem): TxItem {
  const out = { ...item } as Record<string, Record<string, unknown> | undefined>;
  for (const k of Object.keys(out)) {
    const inner = out[k];
    if (inner && inner.ExpressionAttributeValues === undefined) delete inner.ExpressionAttributeValues;
    if (inner && 'Item' in inner && inner.Item) inner.Item = stripUndefinedDeep(inner.Item) as Record<string, unknown>;
  }
  return out as TxItem;
}

/** CancellationReasons come back in raw DynamoDB JSON; we only need flat string/number fields from them. */
function unmarshallLoose(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const av = v as { S?: string; N?: string; BOOL?: boolean };
    if (av?.S !== undefined) out[k] = av.S;
    else if (av?.N !== undefined) out[k] = Number(av.N);
    else if (av?.BOOL !== undefined) out[k] = av.BOOL;
  }
  return out;
}
