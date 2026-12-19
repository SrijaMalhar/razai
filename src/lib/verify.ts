import type { PublicChainStep } from '@razai/core/types';

/**
 * The donor page's own check. It recomputes every seal with the phone's Web Crypto, using the same fixed field
 * order as packages/core/src/custody.ts, then walks the drive root proof from packages/core/src/proof.ts. Nothing
 * the server says about whether a seal holds is used here; only the steps themselves.
 */

export async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function sealInput(prev: string, e: Omit<PublicChainStep, 'prev' | 'seal'>): string {
  return JSON.stringify([prev, e.at, e.type, e.actor, e.bundleId ?? null, e.shelterId ?? null, e.item ?? null, e.qty ?? null, e.detail ?? null]);
}

export interface StepCheck {
  step: PublicChainStep;
  /** The seal this phone worked out for the step. */
  computed: string;
  /** The computed seal matches the stored one, and the step points at the seal before it. */
  ok: boolean;
}

export interface ChainCheck {
  steps: StepCheck[];
  intact: boolean;
  /** The last seal this phone computed, which is what the drive root proof starts from. */
  head?: string;
  /** Where it broke, in words. */
  problem?: string;
}

/** Recomputes a bundle's chain from its first step. Every step after a broken one is marked broken too. */
export async function checkChain(chain: PublicChainStep[]): Promise<ChainCheck> {
  const steps: StepCheck[] = [];
  let prev = '';
  let problem: string | undefined;
  for (const step of chain) {
    const computed = await sha256(sealInput(prev, step));
    const ok = !problem && step.prev === prev && computed === step.seal;
    if (!ok && !problem) {
      problem = step.prev !== prev ? `the ${words(step.type)} step doesn't follow the one before it` : `the ${words(step.type)} step was changed after it was sealed`;
    }
    steps.push({ step, computed, ok });
    // Carry on from what this phone computed, so one change shows up in every seal after it.
    prev = computed;
  }
  return { steps, intact: !problem && steps.length > 0, head: steps.length ? prev : undefined, problem };
}

/** Walks the proof from a bundle's last computed seal up to the root. True only if it lands on the root exactly. */
export async function checkProof(bundleId: string, head: string, proof: { side: 'L' | 'R'; hash: string }[], root: string): Promise<boolean> {
  let h = await sha256(JSON.stringify(['leaf', bundleId, head]));
  for (const p of proof) h = await sha256(JSON.stringify(['node', ...(p.side === 'R' ? [h, p.hash] : [p.hash, h])]));
  return h === root;
}

/** Changes one character of a step, the way someone editing the database by hand might, for the page's demo. */
export function tamper(chain: PublicChainStep[], index: number): PublicChainStep[] {
  return chain.map((s, i) => {
    if (i !== index) return s;
    const minute = Number(s.at.slice(14, 16));
    return { ...s, at: `${s.at.slice(0, 14)}${String((minute + 1) % 60).padStart(2, '0')}${s.at.slice(16)}` };
  });
}

function words(type: string): string {
  return type.toLowerCase().replace(/_/g, ' ');
}
