import { describe, expect, it } from 'vitest';
import { sealOf } from '@razai/core/custody';
import { driveRoot, proofFor } from '@razai/core/proof';
import type { PublicChainStep } from '@razai/core/types';
import { checkChain, checkProof, sealInput, sha256, tamper } from './verify';

/** A bundle's journey, sealed by the server's own code. */
function journey(bundleId: string, path: PublicChainStep['type'][]): PublicChainStep[] {
  let prev = '';
  return path.map((type, i) => {
    const e = {
      type,
      at: `2026-12-18T15:${String(10 + i).padStart(2, '0')}:00.000Z`,
      actor: i === 0 ? 'desk-1' : 'a1b2c3d4-volunteer-sub',
      bundleId,
      shelterId: type === 'BUNDLE_LOGGED' ? undefined : 'S-KG',
      item: 'BLANKET' as const,
      qty: 10,
      detail: type === 'REDIRECT_ACCEPTED' ? 'from S-YP' : undefined,
    };
    const seal = sealOf(prev, e);
    const step = { ...e, prev, seal };
    prev = seal;
    return step;
  });
}

const PATHS: PublicChainStep['type'][][] = [
  ['BUNDLE_LOGGED'],
  ['BUNDLE_LOGGED', 'CLAIMED'],
  ['BUNDLE_LOGGED', 'CLAIMED', 'PICKED_UP', 'VERIFIED'],
  ['BUNDLE_LOGGED', 'CLAIMED', 'PICKED_UP', 'HANDED_OVER', 'VERIFIED'],
  ['BUNDLE_LOGGED', 'CLAIMED', 'HOLD_EXPIRED', 'CLAIMED', 'PICKED_UP', 'VERIFIED'],
  ['BUNDLE_LOGGED', 'CLAIMED', 'RELEASED', 'CLAIMED', 'REDIRECT_ACCEPTED', 'PICKED_UP', 'VERIFIED'],
  ['BUNDLE_LOGGED', 'CLAIMED', 'PICKED_UP', 'REDIRECT_ACCEPTED', 'HANDED_OVER', 'VERIFIED'],
];

describe('the phone recomputes seals the way the server makes them', () => {
  it('hashes text the same as Node', async () => {
    const { createHash } = await import('node:crypto');
    for (const s of ['', 'razai', 'रज़ाई', JSON.stringify(['a', 1, null])]) expect(await sha256(s)).toBe(createHash('sha256').update(s).digest('hex'));
  });

  it.each(PATHS.map((p) => [p.join(' > '), p] as const))('a sealed journey checks out: %s', async (_, path) => {
    const chain = journey('B-7KQ2', path);
    const r = await checkChain(chain);
    expect(r.intact).toBe(true);
    expect(r.steps.every((s) => s.ok)).toBe(true);
    expect(r.head).toBe(chain[chain.length - 1]!.seal);
  });

  const FIELDS = ['at', 'type', 'actor', 'bundleId', 'shelterId', 'item', 'qty', 'detail', 'prev'] as const;
  const full = journey('B-7KQ2', PATHS[5]!);
  const cases = full.flatMap((_, i) => FIELDS.map((f) => [i, f] as const));
  it.each(cases)('an edit to step %i, field %s, is caught on the phone, and every seal after it fails too', async (i, field) => {
    const edited = full.map((s, j) => {
      if (j !== i) return s;
      const v = s[field];
      const changed = field === 'qty' ? 11 : field === 'type' ? (s.type === 'CLAIMED' ? 'RELEASED' : 'CLAIMED') : field === 'item' ? 'THERMAL' : `${v ?? ''}x`;
      return { ...s, [field]: changed } as PublicChainStep;
    });
    const r = await checkChain(edited);
    expect(r.intact).toBe(false);
    expect(r.steps.slice(0, i).every((s) => s.ok)).toBe(true);
    expect(r.steps.slice(i).every((s) => !s.ok)).toBe(true);
    expect(r.problem).toBeTruthy();
  });

  it('catches a step taken out of the middle', async () => {
    const chain = journey('B-7KQ2', PATHS[3]!);
    const r = await checkChain([...chain.slice(0, 2), ...chain.slice(3)]);
    expect(r.intact).toBe(false);
    expect(r.problem).toMatch(/doesn't follow/);
  });

  it('does not call an empty history intact', async () => {
    expect((await checkChain([])).intact).toBe(false);
  });

  it('builds the same seal input as the server, field for field', () => {
    const [step] = journey('B-1', ['BUNDLE_LOGGED']);
    expect(sealOf('', step!)).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(sealInput('', step!))).toEqual(['', step!.at, 'BUNDLE_LOGGED', 'desk-1', 'B-1', null, 'BLANKET', 10, null]);
  });

  it('the page demo changes one character and breaks that seal and the rest', async () => {
    const chain = journey('B-7KQ2', PATHS[2]!);
    const t = tamper(chain, 1);
    expect(t[1]!.at).not.toBe(chain[1]!.at);
    expect(t[1]!.at.length).toBe(chain[1]!.at.length);
    const r = await checkChain(t);
    expect(r.steps.map((s) => s.ok)).toEqual([true, false, false, false]);
  });
});

describe('the phone walks the proof up to the drive root', () => {
  it.each([1, 2, 5, 16, 33])('lands on the root for every bundle of a %i-bundle drive', async (n) => {
    const bundles = Array.from({ length: n }, (_, i) => {
      const chain = journey(`B-${i}`, PATHS[i % PATHS.length]!);
      return { id: `B-${i}`, seal: chain[chain.length - 1]!.seal };
    });
    const { root } = driveRoot(bundles);
    for (const b of bundles) expect(await checkProof(b.id, b.seal, proofFor(bundles, b.id)!, root)).toBe(true);
  });

  it('misses the root when the seal it starts from was changed', async () => {
    const bundles = [0, 1, 2, 3].map((i) => ({ id: `B-${i}`, seal: journey(`B-${i}`, PATHS[2]!)[3]!.seal }));
    const { root } = driveRoot(bundles);
    expect(await checkProof('B-1', bundles[0]!.seal, proofFor(bundles, 'B-1')!, root)).toBe(false);
  });
});
