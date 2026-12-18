import type { LedgerEvent, Shelter, Volunteer } from '@razai/core/types';
import { clock } from '../lib/format';
import { eventNamer } from '../lib/eventText';

export function EventFeed({ events, shelters, volunteers }: { events: LedgerEvent[]; shelters: Shelter[]; volunteers: Volunteer[] }) {
  const text = eventNamer(shelters, volunteers);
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
