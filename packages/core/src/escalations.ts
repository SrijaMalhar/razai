import type { Forecast } from './priority.js';
import { needStatus, rankNeeds } from './priority.js';
import type { Item, Snapshot } from './types.js';
import { ITEM_LABEL } from './types.js';

export type EscalationKind =
  | 'HOLD_EXPIRING'
  | 'RUN_OVERDUE'
  | 'OVER_PLEDGED'
  | 'NEEDS_RECONFIRMATION'
  | 'URGENT_UNCLAIMED'
  | 'AWAITING_CONFIRMATION';

export interface Escalation {
  kind: EscalationKind;
  severity: 'high' | 'medium';
  title: string;
  why: string;
  /** What the coordinator could do. Nothing here acts on its own. */
  action: string;
  bundleId?: string;
  shelterId?: string;
  /** The item a need-based alert is about, so the coordinator can act on that one need. */
  item?: Item;
  volunteerId?: string;
}

const MIN = 60_000;

/** Rule-based watchlist for the coordinator. Pure: same snapshot and time, same list. */
export function detectEscalations(snap: Snapshot, now: string, forecasts: Record<string, Forecast | undefined>): Escalation[] {
  const t = Date.parse(now);
  const shelter = new Map(snap.shelters.map((s) => [s.id, s]));
  const volunteer = new Map(snap.volunteers.map((v) => [v.id, v]));
  const out: Escalation[] = [];

  for (const b of snap.bundles) {
    const vName = b.holderId ? volunteer.get(b.holderId)?.name ?? b.holderId : '';
    const sName = b.shelterId ? shelter.get(b.shelterId)?.name ?? b.shelterId : '';
    if (b.state === 'RESERVED' && b.holdExpiresAt) {
      const left = (Date.parse(b.holdExpiresAt) - t) / MIN;
      if (left <= 5 && left > 0) {
        out.push({
          kind: 'HOLD_EXPIRING', severity: 'medium', bundleId: b.id, volunteerId: b.holderId, shelterId: b.shelterId,
          title: `${vName}'s hold on ${b.id} ends in ${Math.ceil(left)} min`,
          why: 'Not picked up yet. When the hold ends the bundle goes back to the pool.',
          action: `Call ${vName}, or let it expire`,
        });
      }
    }
    if (b.state === 'IN_TRANSIT' && b.expectedBy && Date.parse(b.expectedBy) < t) {
      const late = Math.round((t - Date.parse(b.expectedBy)) / MIN);
      out.push({
        kind: 'RUN_OVERDUE', severity: 'high', bundleId: b.id, volunteerId: b.holderId, shelterId: b.shelterId,
        title: `Check on ${vName}`,
        why: `Picked up ${b.id} for ${sName} but not delivered, ${late} min past the expected time.`,
        action: `Phone ${vName} to make sure they are safe`,
      });
    }
    if (b.state === 'HANDED_OVER' && b.handedOverAt && t - Date.parse(b.handedOverAt) > 30 * MIN) {
      out.push({
        kind: 'AWAITING_CONFIRMATION', severity: 'medium', bundleId: b.id, shelterId: b.shelterId,
        title: `${sName} hasn't confirmed ${b.id}`,
        why: 'Handed over over 30 min ago. It only counts once the caretaker confirms.',
        action: `Ask ${sName}'s caretaker to confirm in their portal`,
      });
    }
  }

  for (const n of snap.needs) {
    const s = shelter.get(n.shelterId);
    if (!s) continue;
    if (n.remaining < 0) {
      const open = snap.suggestions.filter((x) => x.fromShelterId === n.shelterId && x.status === 'OPEN').length;
      out.push({
        kind: 'OVER_PLEDGED', severity: 'high', shelterId: n.shelterId, item: n.item,
        title: `${s.name} now has ${-n.remaining} more ${ITEM_LABEL[n.item].toLowerCase()} coming than it needs`,
        why: 'The caretaker lowered the need after volunteers had set off.',
        action: open ? `${open} redirect ${open === 1 ? 'suggestion is' : 'suggestions are'} waiting for volunteers to accept` : 'No other shelter can take them. Bring the extra back to a collection point.',
      });
    } else if (n.remaining > 0 && needStatus(n, now) === 'NEEDS_RECONFIRMATION') {
      out.push({
        kind: 'NEEDS_RECONFIRMATION', severity: 'medium', shelterId: n.shelterId, item: n.item,
        title: `Is ${s.name}'s need still right?`,
        why: `Last confirmed ${Math.floor((t - Date.parse(n.confirmedAt)) / 3_600_000)} h ago. Ranked lower until confirmed.`,
        action: `Ask the caretaker to tap "Still need ${n.remaining}"`,
      });
    }
  }

  // Only the three most urgent, so the list stays readable at the start of a drive.
  let unclaimed = 0;
  for (const p of rankNeeds({ shelters: snap.shelters, needs: snap.needs, points: snap.points, now, forecasts })) {
    const n = snap.needs.find((x) => x.shelterId === p.shelterId && x.item === p.item);
    if (unclaimed < 3 && p.level === 'HIGH' && n && n.pledged === 0 && n.remaining > 0) {
      unclaimed++;
      out.push({
        kind: 'URGENT_UNCLAIMED', severity: 'high', shelterId: p.shelterId, item: p.item,
        title: `Nobody is taking ${ITEM_LABEL[p.item].toLowerCase()} to ${shelter.get(p.shelterId)?.name}`,
        why: p.reasons.slice(0, 2).join('. '),
        action: 'Ask a free volunteer to take this run',
      });
    }
  }

  const rank = { high: 0, medium: 1 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
