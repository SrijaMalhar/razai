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
  /**
   * The ledger for another drive, such as a public lab run. Needs carry their drive in GSI1PK; a need from a drive
   * this returns nothing for is left alone. Without it, only the main drive is re-planned.
   */
  ledgerFor?: (driveId: string) => Ledger | undefined;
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
  const replan = new Map<string, { shelterId: string; item: Item; driveId: string }>();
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
        const driveId = typeof n.GSI1PK === 'string' && n.GSI1PK.startsWith('DRIVE#') ? n.GSI1PK.slice('DRIVE#'.length) : deps.ledger.driveId;
        replan.set(`${driveId}#${need.shelterId}#${need.item}`, { shelterId: need.shelterId, item: need.item, driveId });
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

  for (const { shelterId, item, driveId } of replan.values()) {
    const ledger = driveId === deps.ledger.driveId ? deps.ledger : deps.ledgerFor?.(driveId);
    if (!ledger) continue;
    const made = await ledger.suggestRedirects({ shelterId, item });
    actions.push(`replan:${shelterId}:${item}:${made.length}`);
    for (const sug of made) {
      try {
        await deps.onSuggested?.(sug);
      } catch {
        actions.push(`alert-failed:${sug.bundleId}`);
      }
    }
    await deps.publish({ driveId: ledger.driveId, kind: 'redirectSuggested', at: now(), shelterId });
  }
  return actions;
}
