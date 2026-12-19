import { createHash } from 'node:crypto';
import { CUSTODY_STEPS } from './custody.js';
import type { Bundle, LedgerEvent, PublicChainStep } from './types.js';

/**
 * Proof a donor can check on their own phone.
 *
 * Each bundle's chain of custody ends in one seal (custody.ts). The drive root folds every bundle's latest seal
 * into one SHA-256 value with a Merkle tree, so the morning report can print a single 64-character root, and a
 * donor's page can show the few hashes that lead from their bundle to it. Change any step of any bundle and its
 * seal changes, its leaf changes, and the root no longer comes out the same.
 *
 *   leaf  = SHA-256 of ["leaf", bundleId, seal]
 *   node  = SHA-256 of ["node", left, right]
 *   order = bundles sorted by id; an odd one out is carried up unchanged
 *
 * The browser does the same with Web Crypto (src/lib/verify.ts); the tests hold the two to each other.
 */

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function leafOf(bundleId: string, seal: string): string {
  return sha(JSON.stringify(['leaf', bundleId, seal]));
}

export function nodeOf(left: string, right: string): string {
  return sha(JSON.stringify(['node', left, right]));
}

export interface ProofStep {
  /** Which side the sibling sits on. */
  side: 'L' | 'R';
  hash: string;
}

type Sealed = Pick<Bundle, 'id' | 'seal'>;

function levels(bundles: Sealed[]): { ids: string[]; tree: string[][] } {
  const sealed = bundles.filter((b): b is Sealed & { seal: string } => typeof b.seal === 'string').sort((a, b) => a.id.localeCompare(b.id));
  const tree = [sealed.map((b) => leafOf(b.id, b.seal))];
  while (tree[tree.length - 1]!.length > 1) {
    const below = tree[tree.length - 1]!;
    const up: string[] = [];
    for (let i = 0; i < below.length; i += 2) up.push(i + 1 < below.length ? nodeOf(below[i]!, below[i + 1]!) : below[i]!);
    tree.push(up);
  }
  return { ids: sealed.map((b) => b.id), tree };
}

/** One root over every sealed bundle in the drive. Empty string when nothing is sealed yet. */
export function driveRoot(bundles: Sealed[]): { root: string; bundles: number } {
  const { ids, tree } = levels(bundles);
  return { root: tree[tree.length - 1]![0] ?? '', bundles: ids.length };
}

/** The hashes that lead from one bundle's leaf to the root, bottom up. Undefined for a bundle that isn't sealed. */
export function proofFor(bundles: Sealed[], bundleId: string): ProofStep[] | undefined {
  const { ids, tree } = levels(bundles);
  let i = ids.indexOf(bundleId);
  if (i < 0) return undefined;
  const path: ProofStep[] = [];
  for (let level = 0; level < tree.length - 1; level++) {
    const row = tree[level]!;
    const sibling = i % 2 === 0 ? i + 1 : i - 1;
    if (sibling < row.length) path.push({ side: i % 2 === 0 ? 'R' : 'L', hash: row[sibling]! });
    i = Math.floor(i / 2);
  }
  return path;
}

/** Walks a path from a bundle's latest seal back up to a root. */
export function rootFrom(bundleId: string, seal: string, path: ProofStep[]): string {
  return path.reduce((h, p) => (p.side === 'R' ? nodeOf(h, p.hash) : nodeOf(p.hash, h)), leafOf(bundleId, seal));
}

/** A sealed step as the public page gets it: what the seal covers, and nothing more. Actors are account ids, never names. */
export type PublicStep = PublicChainStep;

const CUSTODY = new Set<string>(CUSTODY_STEPS);

/** A bundle's sealed steps in chain order, with exactly the fields that go into each seal. */
export function publicSteps(events: LedgerEvent[]): PublicStep[] {
  const steps = events
    .filter((e): e is LedgerEvent & { prev: string; seal: string } => CUSTODY.has(e.type) && typeof e.seal === 'string' && typeof e.prev === 'string')
    .map((e) => ({
      type: e.type,
      at: e.at,
      actor: e.actor,
      bundleId: e.bundleId,
      shelterId: e.shelterId,
      item: e.item,
      qty: e.qty,
      detail: e.detail,
      prev: e.prev,
      seal: e.seal,
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
  // Follow the chain from its first step; anything that doesn't connect is kept at the end for the check to flag.
  const byPrev = new Map(steps.map((s) => [s.prev, s]));
  const ordered: PublicStep[] = [];
  for (let s = byPrev.get(''); s && !ordered.includes(s); s = byPrev.get(s.seal)) ordered.push(s);
  return [...ordered, ...steps.filter((s) => !ordered.includes(s))];
}
