/**
 * Rush test: many test volunteers press "Claim" on the same few runs at the same moment, against the real table.
 * It shows that contention ends in one holder per bundle, no shelter promised more than it asked for,
 * and a stock count that balances throughout. Runs on demo bundles only, and gives every hold back afterwards.
 */
import { checkBalance } from './balance.js';
import { RazaiError } from './errors.js';
import type { Ledger } from './ledger.js';
import { suggestRuns, type Forecast } from './priority.js';

export interface RushReport {
  volunteers: number;
  taps: number;
  won: number;
  lostRace: number;
  needFilled: number;
  busy: number;
  failed: number;
  /** Bundles that ended up with more than one holder. Must be 0. */
  doubleBooked: number;
  /** Needs the rush pushed past what they asked for. Must be 0. */
  overPromised: number;
  /** Needs already over-pledged before the rush, e.g. a shelter that lowered its need mid-route. Not the rush's doing. */
  overBefore: number;
  /**
   * The first wave's taps again, done the simple way (read, then write with no condition) on throwaway copies.
   * Shows what the transaction prevents. Absent if the comparison could not run.
   */
  naive?: { taps: number; bundles: number; told: number; doubleBooked: number; extraPromises: number; worst: number };
  /**
   * How long one claim took inside the API, from the call to the ledger's answer (DynamoDB transaction and any retries),
   * over every tap. Network time to the phone is not included.
   */
  claimMs: { p50: number; p99: number; max: number };
  /** Taps whose answer was "lost on a bad signal", so the phone sent the same claim again. */
  resent: number;
  balancedDuring: boolean;
  balancedAfter: boolean;
  released: number;
  ms: number;
}

export async function rushTest(
  ledger: Ledger,
  opts: { volunteers: number; now: () => string; forecasts: Record<string, Forecast | undefined>; runId: string },
): Promise<RushReport> {
  const t0 = Date.now();
  const before = await ledger.snapshot();
  if (before.bundles.some((b) => !b.seeded)) {
    throw new RazaiError('BAD_STATE', 'The rush test only runs on a demo drive, so it never touches real donations.');
  }

  const ids = Array.from({ length: opts.volunteers }, (_, i) => `test-${opts.runId}-${i + 1}`);
  await Promise.all(ids.map((id, i) => ledger.ensureVolunteer(id, `Test volunteer ${i + 1}`)));

  const report: RushReport = {
    volunteers: ids.length, taps: 0, won: 0, lostRace: 0, needFilled: 0, busy: 0, failed: 0,
    doubleBooked: 0, overPromised: 0, overBefore: 0, resent: 0, claimMs: { p50: 0, p99: 0, max: 0 }, balancedDuring: false, balancedAfter: false, released: 0, ms: 0,
  };
  const winners = new Map<string, string>(); // bundleId -> volunteer
  let waiting = ids;
  let firstWave: { volunteerId: string; bundleId: string }[] = [];
  const timings: number[] = [];

  // Wave 1: everyone sees the same top three runs and most tap the first.
  // Waves 2 and 3: whoever lost looks again, like the app suggests, and spreads over what is still free.
  for (let wave = 0; wave < 3 && waiting.length; wave++) {
    const snap = await ledger.snapshot();
    const options = suggestRuns({
      bundles: snap.bundles, points: snap.points, shelters: snap.shelters, needs: snap.needs,
      now: opts.now(), forecasts: opts.forecasts, limit: wave === 0 ? 3 : 6,
    });
    if (!options.length) break;
    const pickFor = (i: number) => (wave === 0 ? options[i % 10 < 6 ? 0 : i % 10 < 9 ? 1 : 2] : options[i % options.length]) ?? options[0]!;
    if (wave === 0) firstWave = waiting.map((volunteerId, i) => ({ volunteerId, bundleId: pickFor(i).bundleId }));
    const results = await Promise.all(
      waiting.map(async (volunteerId, i) => {
        // Most people tap the first card they see.
        const pick = pickFor(i);
        report.taps++;
        const req = { bundleId: pick.bundleId, shelterId: pick.shelterId, volunteerId, requestId: `rush-${opts.runId}-${wave}-${volunteerId}` };
        try {
          // One in five phones in the first wave is on a bad signal: the claim reaches the server but the answer
          // never comes back, so the phone sends the very same claim again. The request id makes that one claim.
          if (wave === 0 && i % 5 === 4) {
            report.resent++;
            await ledger.claim(req).catch(() => undefined);
          }
          const started = performance.now();
          try {
            await ledger.claim(req);
          } finally {
            timings.push(performance.now() - started);
          }
          if (winners.has(pick.bundleId)) report.doubleBooked++;
          winners.set(pick.bundleId, volunteerId);
          report.won++;
          return undefined;
        } catch (e) {
          const code = e instanceof RazaiError ? e.code : 'INTERNAL';
          if (code === 'BUNDLE_TAKEN') report.lostRace++;
          else if (code === 'NEED_FILLED') report.needFilled++;
          else if (code === 'BUSY_RETRY') report.busy++;
          else report.failed++;
          return volunteerId;
        }
      }),
    );
    waiting = results.filter((v): v is string => !!v);
  }

  const during = await ledger.snapshot();
  report.balancedDuring = checkBalance(during).ok;
  // A need can already be over-pledged before the rush (its shelter lowered it while volunteers were on the way).
  // Only count needs the rush itself pushed past what they asked for.
  const remainingBefore = new Map(before.needs.map((n) => [`${n.shelterId}#${n.item}`, n.remaining]));
  report.overBefore = before.needs.filter((n) => n.remaining < 0).length;
  report.overPromised = during.needs.filter((n) => n.remaining < Math.min(0, remainingBefore.get(`${n.shelterId}#${n.item}`) ?? 0)).length;
  const held = during.bundles.filter((b) => b.state === 'RESERVED' && b.holderId?.startsWith(`test-${opts.runId}-`));
  report.doubleBooked += held.length - new Set(held.map((b) => b.id)).size;

  // Give every test hold back.
  const released = await Promise.all(held.map((b) => ledger.release({ bundleId: b.id, reason: 'RELEASED', actor: 'coordinator' }).catch(() => false)));
  report.released = released.filter(Boolean).length;
  report.balancedAfter = checkBalance(await ledger.snapshot()).ok;
  report.ms = Date.now() - t0;
  report.claimMs = percentiles(timings);

  // The same first wave without the transaction, for the side-by-side.
  if (firstWave.length) {
    try {
      const told = [...(await ledger.naiveRace(opts.runId, firstWave)).values()];
      report.naive = {
        taps: firstWave.length,
        bundles: told.length,
        told: told.reduce((s, n) => s + n, 0),
        doubleBooked: told.filter((n) => n > 1).length,
        extraPromises: told.reduce((s, n) => s + Math.max(0, n - 1), 0),
        worst: Math.max(0, ...told),
      };
    } catch {
      report.naive = undefined;
    }
  }
  return report;
}

/** Nearest-rank percentiles, rounded to whole milliseconds. */
export function percentiles(xs: number[]): { p50: number; p99: number; max: number } {
  if (!xs.length) return { p50: 0, p99: 0, max: 0 };
  const sorted = [...xs].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
  return { p50: Math.round(at(50)), p99: Math.round(at(99)), max: Math.round(sorted[sorted.length - 1]!) };
}
