import type { Ledger } from './ledger.js';
import type { ForecastProvider } from './forecast.js';
import { RazaiError, isBusyError } from './errors.js';
import { checkBalance } from './balance.js';
import { detectEscalations } from './escalations.js';
import { rankNeeds, scoreNeed, suggestRuns, type RunOption } from './priority.js';
import { rushTest } from './rush.js';
import { compareCoordination } from './compare.js';
import { planNight } from './frostline.js';
import { distanceSource } from './geo.js';
import { normalizeDonationCode } from './codes.js';
import { ITEMS, type CollectionPoint, type Item, type Role, type Shelter } from './types.js';

export interface Caller {
  userId: string;
  role: Role;
  name: string;
  /** Caretakers only. */
  shelterId?: string;
  /** A shared demo account: anyone can sign in as it, so it only ever reads or changes the demo drive. */
  demo?: boolean;
}

export interface ChangeNotice {
  driveId: string;
  kind: string;
  at: string;
  bundleId?: string;
  shelterId?: string;
}

export interface ServiceDeps {
  ledger: Ledger;
  forecasts: ForecastProvider;
  /** Road routes between collection points and shelters (Amazon Location Service in the cloud). Optional: without it, distances are estimated. */
  roads?: { refresh(points: CollectionPoint[], shelters: Shelter[]): Promise<void> };
  /** Tell every open screen that something changed. AppSync subscription in the cloud, SSE locally. */
  publish: (c: ChangeNotice) => Promise<void>;
  now?: () => Date;
}

type Handler = (input: Record<string, unknown>, caller: Caller) => Promise<unknown>;

// ---- tiny input validation, so bad input fails with a clear message before it reaches DynamoDB

function str(input: Record<string, unknown>, key: string, max = 64): string {
  const v = input[key];
  if (typeof v !== 'string' || v.trim() === '' || v.length > max) throw new RazaiError('INVALID_INPUT', `${key} is required`);
  return v.trim();
}
function optStr(input: Record<string, unknown>, key: string, max = 200): string | undefined {
  const v = input[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || v.length > max) throw new RazaiError('INVALID_INPUT', `${key} must be text`);
  return v.trim();
}
function int(input: Record<string, unknown>, key: string, min: number, max: number): number {
  const v = input[key];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new RazaiError('INVALID_INPUT', `${key} must be a whole number from ${min} to ${max}`);
  }
  return v;
}
function item(input: Record<string, unknown>): Item {
  const v = input.item;
  if (typeof v !== 'string' || !(ITEMS as readonly string[]).includes(v)) throw new RazaiError('INVALID_INPUT', 'Unknown item');
  return v as Item;
}
function optPoint(input: Record<string, unknown>): { lat: number; lng: number } | undefined {
  const v = input.from as { lat?: unknown; lng?: unknown } | undefined;
  if (!v) return undefined;
  if (typeof v.lat !== 'number' || typeof v.lng !== 'number' || Math.abs(v.lat) > 90 || Math.abs(v.lng) > 180) {
    throw new RazaiError('INVALID_INPUT', 'from must be {lat, lng}');
  }
  return { lat: v.lat, lng: v.lng };
}

function requireRole(caller: Caller, ...roles: Role[]) {
  if (!roles.includes(caller.role)) throw new RazaiError('NOT_HOLDER', `Only a ${roles.join(' or ')} can do this`);
}

/** A caretaker can only act for their own shelter; a coordinator for any. */
function shelterFor(caller: Caller, input: Record<string, unknown>): string {
  if (caller.role === 'caretaker') {
    if (!caller.shelterId) throw new RazaiError('NOT_HOLDER', 'Your account is not linked to a shelter yet');
    return caller.shelterId;
  }
  requireRole(caller, 'coordinator');
  return str(input, 'shelterId');
}

/**
 * Puts this volunteer's run from tonight's Frostline plan at the top of their list, marked as part of the plan.
 * Free volunteers are lined up by id and the plan's runs by cold at stake, so each phone is offered a different
 * planned run rather than everyone racing for the same one. The claim itself is unchanged.
 */
export function withPlannedRun(
  volunteerId: string,
  snap: Awaited<ReturnType<Ledger['snapshot']>>,
  now: string,
  forecasts: Parameters<typeof planNight>[1]['forecasts'],
  options: RunOption[],
): RunOption[] {
  const free = snap.volunteers.filter((v) => v.available !== false && !v.activeBundleId).map((v) => v.id).sort();
  const index = free.indexOf(volunteerId);
  if (index < 0) return options;
  let plan: ReturnType<typeof planNight>;
  try {
    plan = planNight(snap, { now, forecasts, riders: free.length });
  } catch (e) {
    // A plan is a suggestion. If it can't be made, the volunteer still gets the ranked runs.
    console.error('[frostline]', e);
    return options;
  }
  const trip = plan.trips[index];
  const bundle = trip && snap.bundles.find((b) => b.id === trip.bundleId);
  const shelter = trip && snap.shelters.find((s) => s.id === trip.shelterId);
  const need = trip && snap.needs.find((n) => n.shelterId === trip.shelterId && n.item === trip.item);
  if (!trip || !bundle || !shelter || !need) return options;
  const planned: RunOption = {
    bundleId: bundle.id,
    pointId: bundle.pointId,
    shelterId: shelter.id,
    item: bundle.item,
    qty: bundle.qty,
    km: trip.km,
    priority: scoreNeed({ shelter, need, now, forecast: forecasts[shelter.id], distanceKm: trip.km }),
    planned: { arriveAt: trip.arriveAt, beforeColdest: trip.beforeColdest },
  };
  return [planned, ...options.filter((o) => !(o.shelterId === planned.shelterId && o.item === planned.item))].slice(0, options.length || 1);
}

export class RazaiService {
  private readonly ops: Record<string, { write: boolean; run: Handler }>;

  constructor(private readonly deps: ServiceDeps) {
    const L = deps.ledger;
    this.ops = {
      // ------------------------------------------------------------ reads
      compare: {
        write: false,
        run: async (_input, caller) => {
          requireRole(caller, 'coordinator');
          const snap = await L.snapshot();
          return compareCoordination(snap, { now: this.now(), forecasts: await deps.forecasts.get(snap.shelters) });
        },
      },
      frostline: {
        write: false,
        run: async (_input, caller) => {
          requireRole(caller, 'coordinator');
          const snap = await L.snapshot();
          const [forecasts] = await Promise.all([deps.forecasts.get(snap.shelters), deps.roads?.refresh(snap.points, snap.shelters)]);
          return planNight(snap, { now: this.now(), forecasts });
        },
      },
      me: {
        write: false,
        run: async (_input, caller) => caller,
      },
      dashboard: {
        write: false,
        run: async (_input, caller) => {
          const snap = await L.snapshot();
          const [forecasts] = await Promise.all([deps.forecasts.get(snap.shelters), deps.roads?.refresh(snap.points, snap.shelters)]);
          const now = this.now();
          const visibleSnap =
            caller.role === 'coordinator'
              ? snap
              : // Volunteers and caretakers don't need other volunteers' names or every suggestion.
                { ...snap, suggestions: snap.suggestions.filter((s) => s.volunteerId === caller.userId) };
          return {
            snapshot: visibleSnap,
            balance: checkBalance(snap),
            priorities: rankNeeds({ shelters: snap.shelters, needs: snap.needs, points: snap.points, now, forecasts }),
            escalations: caller.role === 'coordinator' ? detectEscalations(snap, now, forecasts) : [],
            forecasts,
            distances: distanceSource(),
            events: caller.role === 'coordinator' ? await L.events(40) : [],
            now,
          };
        },
      },
      myRuns: {
        write: false,
        run: async (input, caller) => {
          requireRole(caller, 'volunteer');
          await L.ensureVolunteer(caller.userId, caller.name);
          const snap = await L.snapshot();
          const [forecasts] = await Promise.all([deps.forecasts.get(snap.shelters), deps.roads?.refresh(snap.points, snap.shelters)]);
          const active = snap.bundles.find(
            (b) => b.holderId === caller.userId && (b.state === 'RESERVED' || b.state === 'IN_TRANSIT'),
          );
          const available = snap.volunteers.find((v) => v.id === caller.userId)?.available !== false;
          return {
            active,
            available,
            activeShelter: active ? snap.shelters.find((s) => s.id === active.shelterId) : undefined,
            activePoint: active ? snap.points.find((p) => p.id === active.pointId) : undefined,
            redirects: snap.suggestions.filter((s) => s.volunteerId === caller.userId && s.status === 'OPEN'),
            options: active || !available
              ? []
              : withPlannedRun(
                  caller.userId,
                  snap,
                  this.now(),
                  forecasts,
                  suggestRuns({
                    from: optPoint(input),
                    bundles: snap.bundles,
                    points: snap.points,
                    shelters: snap.shelters,
                    needs: snap.needs,
                    now: this.now(),
                    forecasts,
                    limit: 3,
                  }),
                ),
            shelters: snap.shelters,
            points: snap.points,
            distances: distanceSource(),
          };
        },
      },
      incoming: {
        write: false,
        run: async (input, caller) => {
          const shelterId = shelterFor(caller, input);
          const snap = await L.snapshot();
          return {
            shelter: snap.shelters.find((s) => s.id === shelterId),
            needs: snap.needs.filter((n) => n.shelterId === shelterId),
            incoming: await L.incomingFor(shelterId),
          };
        },
      },
      bundleHistory: {
        write: false,
        run: async (input, caller) => {
          requireRole(caller, 'coordinator');
          return L.bundleHistory(str(input, 'bundleId'));
        },
      },

      custody: {
        write: false,
        run: async (input, caller) => {
          requireRole(caller, 'coordinator');
          return L.custody(str(input, 'bundleId'));
        },
      },
      auditCustody: {
        write: false,
        run: async (_input, caller) => {
          requireRole(caller, 'coordinator');
          return L.auditCustody();
        },
      },

      // ------------------------------------------------------------ coordinator
      logBundle: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'coordinator');
          const donorEmail = optStr(input, 'donorEmail', 254)?.trim() || undefined;
          if (donorEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(donorEmail)) {
            throw new RazaiError('INVALID_INPUT', 'That donor email does not look right');
          }
          const typed = optStr(input, 'donationCode', 20);
          const donationCode = typed ? normalizeDonationCode(typed) : undefined;
          if (typed && !donationCode) throw new RazaiError('INVALID_INPUT', 'That donation code does not look right');
          // A demo account is shared with anyone who opens the judge pass: it never sends mail to an address it was given.
          if (donorEmail && caller.demo) throw new RazaiError('INVALID_INPUT', 'Demo accounts do not send receipts by email');
          return L.logBundle({
            seeded: caller.demo || undefined,
            pointId: str(input, 'pointId'),
            item: item(input),
            qty: int(input, 'qty', 1, 200),
            donorEmail,
            donationCode,
            actor: caller.userId,
            requestId: str(input, 'requestId'),
          });
        },
      },

      openDonation: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'coordinator');
          return L.openDonation({ pointId: str(input, 'pointId') });
        },
      },

      // ------------------------------------------------------------ caretaker (or coordinator on their behalf)
      setNeed: {
        write: true,
        run: async (input, caller) => {
          if (caller.role !== 'coordinator') requireRole(caller, 'caretaker');
          return L.setNeed({
            shelterId: shelterFor(caller, input),
            item: item(input),
            requested: int(input, 'requested', 0, 5000),
            actor: caller.userId,
            requestId: optStr(input, 'requestId'),
            via: input.via === 'voice' ? 'by voice note' : caller.role === 'coordinator' ? 'phoned in, entered by the coordinator' : undefined,
          });
        },
      },
      rushTest: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'coordinator');
          const n = input.volunteers === undefined ? 50 : int(input, 'volunteers', 10, 100);
          const snap = await L.snapshot();
          const forecasts = await deps.forecasts.get(snap.shelters);
          return rushTest(L, { volunteers: n, now: () => this.now(), forecasts, runId: Math.random().toString(36).slice(2, 6) });
        },
      },
      telegramLinkCode: {
        write: true,
        run: async (_input, caller) => {
          // Caretakers send voice notes; volunteers get re-route and hold reminders.
          if (caller.role !== 'caretaker' && caller.role !== 'volunteer') throw new RazaiError('INVALID_INPUT', 'Only caretakers and volunteers link Telegram');
          if (caller.demo) throw new RazaiError('INVALID_INPUT', 'Demo accounts are shared, so they cannot link a Telegram chat');
          return L.createLinkCode(caller.userId);
        },
      },
      reconfirmNeed: {
        write: true,
        run: async (input, caller) => L.reconfirmNeed({ shelterId: shelterFor(caller, input), item: item(input), actor: caller.userId }),
      },
      confirmReceived: {
        write: true,
        run: async (input, caller) =>
          L.caretakerConfirm({
            bundleId: str(input, 'bundleId'),
            shelterId: shelterFor(caller, input),
            actor: caller.userId,
            requestId: str(input, 'requestId'),
          }),
      },

      // ------------------------------------------------------------ volunteer
      claim: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'volunteer');
          await L.ensureVolunteer(caller.userId, caller.name);
          if ((await L.volunteer(caller.userId))?.available === false) {
            throw new RazaiError('BAD_STATE', 'You are set to not riding. Switch on "I can ride now" to take a run.');
          }
          try {
            return await L.claim({
              bundleId: str(input, 'bundleId'),
              shelterId: str(input, 'shelterId'),
              volunteerId: caller.userId,
              requestId: str(input, 'requestId'),
            });
          } catch (e) {
            // Say who got there first, so a lost race reads as teamwork rather than an error.
            const holder = e instanceof RazaiError && e.code === 'BUNDLE_TAKEN' ? e.detail?.holderId : undefined;
            if (typeof holder === 'string' && e instanceof RazaiError && e.detail?.state === 'RESERVED') {
              const name = (await L.volunteerName(holder).catch(() => undefined)) ?? 'Another volunteer';
              throw new RazaiError('BUNDLE_TAKEN', `${name} reserved this a moment ago. Pick your next best run below.`, e.detail);
            }
            throw e;
          }
        },
      },
      setAvailable: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'volunteer');
          if (typeof input.available !== 'boolean') throw new RazaiError('INVALID_INPUT', 'available must be true or false');
          await L.ensureVolunteer(caller.userId, caller.name);
          return L.setAvailable(caller.userId, input.available);
        },
      },
      release: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'volunteer', 'coordinator');
          return L.release({ bundleId: str(input, 'bundleId'), reason: 'RELEASED', actor: caller.role === 'coordinator' ? 'coordinator' : caller.userId });
        },
      },
      pickup: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'volunteer');
          return L.pickup({ bundleId: str(input, 'bundleId'), scannedId: str(input, 'scannedId'), volunteerId: caller.userId, requestId: str(input, 'requestId') });
        },
      },
      verify: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'volunteer');
          const code = str(input, 'code', 8);
          if (!/^\d{4}$/.test(code)) throw new RazaiError('INVALID_INPUT', 'The code is 4 digits');
          return L.verifyWithCode({ bundleId: str(input, 'bundleId'), volunteerId: caller.userId, code, requestId: str(input, 'requestId') });
        },
      },
      handOver: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'volunteer');
          return L.handOver({ bundleId: str(input, 'bundleId'), volunteerId: caller.userId, requestId: str(input, 'requestId') });
        },
      },
      acceptRedirect: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'volunteer');
          return L.acceptRedirect({ volunteerId: caller.userId, bundleId: str(input, 'bundleId'), requestId: str(input, 'requestId') });
        },
      },
      declineRedirect: {
        write: true,
        run: async (input, caller) => {
          requireRole(caller, 'volunteer');
          await L.declineRedirect({ volunteerId: caller.userId, bundleId: str(input, 'bundleId') });
          return { ok: true };
        },
      },
    };
  }

  private now(): string {
    return (this.deps.now ?? (() => new Date()))().toISOString();
  }

  /** The one thing anyone can ask without signing in: where a donation is, by the code the donor holds. */
  async trackDonation(input: unknown): Promise<unknown> {
    const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    return this.deps.ledger.trackDonation(str(args, 'code', 20));
  }

  get operations(): string[] {
    return Object.keys(this.ops);
  }

  /** Writes must arrive as GraphQL mutations, reads as queries. */
  /** The demo drive: every shelter on it was put there by the seed. A real drive (pilot:setup) has none of those. */
  private async onDemoDrive(): Promise<boolean> {
    const { shelters } = await this.deps.ledger.snapshot();
    return shelters.length > 0 && shelters.every((s) => s.seeded);
  }

  isWrite(op: string): boolean | undefined {
    return Object.hasOwn(this.ops, op) ? this.ops[op]!.write : undefined;
  }

  async call(op: string, input: unknown, caller: Caller): Promise<unknown> {
    // Own keys only: "constructor" or "__proto__" must read as unknown, not reach Object's own members.
    const entry = Object.hasOwn(this.ops, op) ? this.ops[op] : undefined;
    if (!entry) throw new RazaiError('INVALID_INPUT', `Unknown operation ${op}`);
    const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    if (caller.demo && op !== 'me' && !(await this.onDemoDrive())) {
      throw new RazaiError('NOT_HOLDER', 'This is a shared demo account and tonight\'s drive is a real one, so it stays closed to it');
    }
    const result = await entry.run(args, caller);
    if (entry.write) {
      await this.deps.publish({
        driveId: this.deps.ledger.driveId,
        kind: op,
        at: this.now(),
        bundleId: typeof args.bundleId === 'string' ? args.bundleId : undefined,
        shelterId: typeof args.shelterId === 'string' ? args.shelterId : caller.shelterId,
      });
    }
    return result;
  }
}

/** Errors the client may show as-is. Anything else is logged and reported as a generic failure. */
export function toClientError(e: unknown): { code: string; message: string; detail?: unknown } {
  if (e instanceof RazaiError) return { code: e.code, message: e.message, detail: e.detail?.holderId ? { holderId: e.detail.holderId } : undefined };
  if (isBusyError(e)) return { code: 'BUSY_RETRY', message: 'Lots of claims at once. Tap again.' };
  return { code: 'INTERNAL', message: 'Something went wrong on our side. Refresh to see the latest state.' };
}
