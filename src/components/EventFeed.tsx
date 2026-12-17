import type { LedgerEvent, Shelter, Volunteer } from '@razai/core/types';
import { clock, qtyLabel } from '../lib/format';

export function EventFeed({ events, shelters, volunteers }: { events: LedgerEvent[]; shelters: Shelter[]; volunteers: Volunteer[] }) {
  const sName = (id?: string) => shelters.find((s) => s.id === id)?.name ?? id ?? '';
  const who = (id: string) => volunteers.find((v) => v.id === id)?.name ?? (id.startsWith('demo-care') ? 'Caretaker' : id === 'system' ? 'Razai' : id.startsWith('demo-coord') ? 'Coordinator' : id);
  const text = (e: LedgerEvent) => {
    const what = e.item && e.qty ? qtyLabel(e.item, e.qty) : '';
    switch (e.type) {
      case 'BUNDLE_LOGGED': return `${e.bundleId} logged: ${what}`;
      case 'CLAIMED': return `${who(e.actor)} claimed ${e.bundleId} for ${sName(e.shelterId)}`;
      case 'HOLD_EXPIRED': return `Hold on ${e.bundleId} ran out; back in the pool`;
      case 'RELEASED': return `${who(e.actor)} released ${e.bundleId}`;
      case 'PICKED_UP': return `${who(e.actor)} picked up ${e.bundleId}`;
      case 'HANDED_OVER': return `${who(e.actor)} handed over ${e.bundleId} at ${sName(e.shelterId)}`;
      case 'VERIFIED': return `${what} verified at ${sName(e.shelterId)}`;
      case 'NEED_SET': return `${sName(e.shelterId)} now asks for ${e.qty} ${e.item ? qtyLabel(e.item, 2).replace(/^2 /, '') : ''} (${e.detail ?? ''})`;
      case 'NEED_RECONFIRMED': return `${sName(e.shelterId)} confirmed its need`;
      case 'REDIRECT_SUGGESTED': return `Suggested sending ${e.bundleId} to ${sName(e.shelterId)} instead`;
      case 'REDIRECT_ACCEPTED': return `${who(e.actor)} re-routed ${e.bundleId} to ${sName(e.shelterId)}`;
      case 'REDIRECT_DECLINED': return `${who(e.actor)} kept their original route for ${e.bundleId}`;
    }
  };
  return (
    <ul className="feed">
      {events.map((e) => (
        <li key={e.id}>
          <time>{clock(e.at)}</time>
          <span>{text(e)}</span>
        </li>
      ))}
    </ul>
  );
}
