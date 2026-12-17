import { randomUUID } from 'node:crypto';
import { createTable, dropTable, localClients } from '../src/table.js';
import { Ledger } from '../src/ledger.js';
import type { Item } from '../src/types.js';

/** A controllable clock so hold expiry can be tested without waiting 20 minutes. */
export class TestClock {
  t = Date.parse('2026-12-18T21:00:00+05:30');
  now = () => new Date(this.t);
  advanceMinutes(m: number) {
    this.t += m * 60_000;
  }
}

export async function freshLedger(opts: { clock?: TestClock } = {}) {
  const { client, doc } = localClients();
  const table = `razai-test-${randomUUID().slice(0, 8)}`;
  await createTable(client, table);
  const clock = opts.clock ?? new TestClock();
  const ledger = new Ledger({ doc, table, now: clock.now, driveId: 'test' });
  return {
    ledger,
    clock,
    table,
    cleanup: () => dropTable(client, table),
  };
}

/** Two collection points, three shelters, N volunteers, all clearly seeded. */
export async function seed(ledger: Ledger, volunteers = 5) {
  await ledger.putPoint({ id: 'P-HOSTEL', name: 'Girls hostel', lat: 28.5672, lng: 77.2100, seeded: true });
  await ledger.putPoint({ id: 'P-GURUDWARA', name: 'Gurudwara', lat: 28.5830, lng: 77.2390, seeded: true });
  await ledger.putShelter({ id: 'S-SKK', name: 'Sarai Kale Khan', area: 'South East', lat: 28.5890, lng: 77.2560, capacity: 80, occupancy: 78, hasChildren: true, hasElderly: true, seeded: true });
  await ledger.putShelter({ id: 'S-NZM', name: 'Nizamuddin', area: 'South East', lat: 28.5910, lng: 77.2450, capacity: 60, occupancy: 40, hasChildren: false, hasElderly: true, seeded: true });
  await ledger.putShelter({ id: 'S-AIIMS', name: 'AIIMS gate', area: 'South', lat: 28.5672, lng: 77.2080, capacity: 100, occupancy: 90, hasChildren: false, hasElderly: false, seeded: true });
  for (let i = 1; i <= volunteers; i++) {
    await ledger.putVolunteer({ id: `V${i}`, name: `Volunteer ${i}`, seeded: true });
  }
}

let bundleCounter = 0;
export async function bundles(ledger: Ledger, n: number, item: Item = 'BLANKET', qty = 10, pointId = 'P-HOSTEL') {
  const out = [];
  for (let i = 0; i < n; i++) out.push(await ledger.logBundle({ id: `B-${++bundleCounter}`, pointId, item, qty, actor: 'coordinator', seeded: true }));
  return out;
}
