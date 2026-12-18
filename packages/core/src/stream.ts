import type { Ledger } from './ledger.js';
import type { ChangeNotice } from './service.js';
import type { Bundle, Item, Need, RedirectSuggestion } from './types.js';

export interface StreamRecordLite {
  eventName?: 'INSERT' | 'MODIFY' | 'REMOVE' | string;
  /** Already unmarshalled into plain objects. */
  newImage?: Record<string, unknown>;
  oldImage?: Record<string, unknown>;
}

export interface StreamDeps {
  ledger: Ledger;
  publish: (c: ChangeNotice) => Promise<void>;
  /** Called once per bundle that just became VERIFIED. Used for the donor receipt. */
  onVerified?: (bundle: Bundle) => Promise<void>;
  /** Called once per new re-route suggestion. Used to tell the volunteer on Telegram. Failures never stop the replan. */
  onSuggested?: (s: RedirectSuggestion) => Promise<void>;
  now?: () => Date;
}

/**
 * Reacts to table changes. In AWS this runs on DynamoDB Streams; locally the dev server polls
 * DynamoDB Local's stream and calls the same function, so both paths are the same code.
 */
export async function handleStream(records: StreamRecordLite[], deps: StreamDeps): Promise<string[]> {
  const actions: string[] = [];
  const replan = new Map<string, { shelterId: string; item: Item }>();
  const now = () => (deps.now ?? (() => new Date()))().toISOString();

  for (const r of records) {
    const n = r.newImage;
    const o = r.oldImage;
    if (!n) continue;
    if (n.kind === 'need') {
      const need = n as unknown as Need;
      const before = o as unknown as Need | undefined;
      // Only when this change pushed the need into over-pledged territory (or deeper), not on every claim.
      if (need.remaining < 0 && (!before || before.remaining !== need.remaining)) {
        replan.set(`${need.shelterId}#${need.item}`, { shelterId: need.shelterId, item: need.item });
      }
    }
    if (n.kind === 'bundle' && n.state === 'VERIFIED' && o?.state !== 'VERIFIED' && deps.onVerified) {
      const email = await deps.ledger.donorEmailFor(String(n.id));
      if (email) {
        await deps.onVerified({ ...(n as unknown as Bundle), donorEmail: email });
        actions.push(`receipt:${String(n.id)}`);
      }
    }
  }

  for (const { shelterId, item } of replan.values()) {
    const made = await deps.ledger.suggestRedirects({ shelterId, item });
    actions.push(`replan:${shelterId}:${item}:${made.length}`);
    for (const sug of made) {
      try {
        await deps.onSuggested?.(sug);
      } catch {
        actions.push(`alert-failed:${sug.bundleId}`);
      }
    }
    await deps.publish({ driveId: deps.ledger.driveId, kind: 'redirectSuggested', at: now(), shelterId });
  }
  return actions;
}
