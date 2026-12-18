import { createHash } from 'node:crypto';
import type { Bundle, BundleState, LedgerEvent } from './types.js';

/**
 * Chain of custody. Every step that moves a bundle (logged, claimed, released, picked up, handed over, verified,
 * re-routed) is sealed: its seal is a SHA-256 of the step and the seal before it, and the bundle keeps the latest
 * seal. The step and the new seal are written in the same transaction, which only goes through if the bundle's
 * seal is still the one that was read, so the chain can't fork.
 *
 * Anyone who edits a past step afterwards, even straight in the database, breaks every seal after it, and
 * verifyCustody says where. That is the difference between "the log says so" and "the log can show it wasn't changed".
 */

/** Steps that change where a bundle is or who has it. Suggestions and need changes are not custody. */
export const CUSTODY_STEPS = ['BUNDLE_LOGGED', 'CLAIMED', 'HOLD_EXPIRED', 'RELEASED', 'PICKED_UP', 'HANDED_OVER', 'VERIFIED', 'REDIRECT_ACCEPTED'] as const;

type Sealable = Pick<LedgerEvent, 'type' | 'at' | 'actor' | 'bundleId' | 'shelterId' | 'item' | 'qty' | 'detail'>;

export function sealOf(prev: string, e: Sealable): string {
  // A fixed field order, so the same step always hashes the same way.
  const body = JSON.stringify([prev, e.at, e.type, e.actor, e.bundleId ?? null, e.shelterId ?? null, e.item ?? null, e.qty ?? null, e.detail ?? null]);
  return createHash('sha256').update(body).digest('hex');
}

const AFTER: Partial<Record<LedgerEvent['type'], BundleState>> = {
  BUNDLE_LOGGED: 'AVAILABLE',
  CLAIMED: 'RESERVED',
  HOLD_EXPIRED: 'AVAILABLE',
  RELEASED: 'AVAILABLE',
  PICKED_UP: 'IN_TRANSIT',
  HANDED_OVER: 'HANDED_OVER',
  VERIFIED: 'VERIFIED',
};

export interface CustodyCheck {
  bundleId: string;
  /** Sealed steps found on the chain, oldest first. */
  steps: number;
  intact: boolean;
  /** The bundle was logged before seals existed; nothing to check. */
  unsealed?: boolean;
  /** What failed, in words, when intact is false. */
  problem?: string;
  /** First 12 characters of the latest seal, for showing. */
  seal?: string;
}

/**
 * Walk the chain from the first step and check each seal, then check the bundle as it stands agrees with
 * where the chain says it should be (state, shelter, size).
 */
export function verifyCustody(bundle: Pick<Bundle, 'id' | 'state' | 'shelterId' | 'item' | 'qty'> & { seal?: string }, events: LedgerEvent[]): CustodyCheck {
  const sealed = events.filter((e): e is LedgerEvent & { prev: string; seal: string } => typeof e.seal === 'string' && typeof e.prev === 'string');
  if (!bundle.seal && sealed.length === 0) return { bundleId: bundle.id, steps: 0, intact: true, unsealed: true };
  const byPrev = new Map<string, (typeof sealed)[number]>();
  for (const e of sealed) {
    if (byPrev.has(e.prev)) return { bundleId: bundle.id, steps: 0, intact: false, problem: 'two steps claim the same place in the chain' };
    byPrev.set(e.prev, e);
  }
  let cur = '';
  let steps = 0;
  let state: BundleState | undefined;
  let shelterId: string | undefined;
  let first: (typeof sealed)[number] | undefined;
  for (let e = byPrev.get(cur); e; e = byPrev.get(cur)) {
    first ??= e;
    if (sealOf(e.prev, e) !== e.seal) {
      return { bundleId: bundle.id, steps, intact: false, problem: `the ${label(e.type)} step at ${e.at} was changed after it was sealed` };
    }
    if (e.bundleId !== bundle.id) return { bundleId: bundle.id, steps, intact: false, problem: 'a step from another bundle is in this chain' };
    state = AFTER[e.type] ?? state;
    if (e.type === 'CLAIMED' || e.type === 'REDIRECT_ACCEPTED') shelterId = e.shelterId;
    if (e.type === 'HOLD_EXPIRED' || e.type === 'RELEASED') shelterId = undefined;
    cur = e.seal;
    steps++;
  }
  if (steps < sealed.length) return { bundleId: bundle.id, steps, intact: false, problem: `${sealed.length - steps} sealed steps don't connect to the chain` };
  if (cur !== bundle.seal) return { bundleId: bundle.id, steps, intact: false, problem: "the bundle's seal doesn't match its last step" };
  if (first && (first.item !== bundle.item || first.qty !== bundle.qty)) {
    return { bundleId: bundle.id, steps, intact: false, problem: 'the bundle says a different item or size than when it was logged' };
  }
  if (state !== bundle.state) return { bundleId: bundle.id, steps, intact: false, problem: `the bundle says ${bundle.state} but its steps end at ${state}` };
  if ((shelterId ?? undefined) !== (bundle.shelterId ?? undefined)) {
    return { bundleId: bundle.id, steps, intact: false, problem: "the bundle's shelter doesn't match its steps" };
  }
  return { bundleId: bundle.id, steps, intact: true, seal: cur.slice(0, 12) };
}

function label(type: LedgerEvent['type']): string {
  return type.toLowerCase().replace(/_/g, ' ');
}
