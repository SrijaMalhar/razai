import type { Ledger } from './ledger.js';
import type { Item, Profile } from './types.js';

/**
 * Demo drive for a Delhi college NSS unit. Every record here is flagged `seeded: true` and the UI marks it
 * "Demo data". Shelter names follow real Delhi localities so the map reads naturally, but the needs and
 * occupancy below are made up for the demo, not reported by any real shelter.
 */
export const DEMO = {
  points: [
    { id: 'P-HOSTEL', name: 'Girls hostel, north campus', lat: 28.6889, lng: 77.2096 },
    { id: 'P-ADMIN', name: 'Admin block', lat: 28.6862, lng: 77.2131 },
    { id: 'P-GURUDWARA', name: 'Gurudwara collection desk', lat: 28.6567, lng: 77.2310 },
  ],
  shelters: [
    { id: 'S-KG', name: 'Kashmere Gate shelter', area: 'North', lat: 28.6675, lng: 77.2280, capacity: 80, occupancy: 76, hasChildren: true, hasElderly: true },
    { id: 'S-YP', name: 'Yamuna Pushta shelter', area: 'North East', lat: 28.6560, lng: 77.2480, capacity: 120, occupancy: 118, hasChildren: false, hasElderly: true },
    { id: 'S-JM', name: 'Jama Masjid shelter', area: 'Central', lat: 28.6507, lng: 77.2334, capacity: 60, occupancy: 41, hasChildren: true, hasElderly: false },
    { id: 'S-RL', name: 'Roshanara shelter', area: 'North', lat: 28.6720, lng: 77.2000, capacity: 50, occupancy: 35, hasChildren: false, hasElderly: false },
    { id: 'S-SB', name: 'Sarai Rohilla women\'s shelter', area: 'North West', lat: 28.6650, lng: 77.1870, capacity: 40, occupancy: 38, hasChildren: true, hasElderly: false },
  ],
  needs: [
    ['S-KG', 'BLANKET', 40], ['S-KG', 'JACKET_CHILD', 10],
    ['S-YP', 'BLANKET', 60], ['S-YP', 'THERMAL', 30],
    ['S-JM', 'BLANKET', 20], ['S-JM', 'JACKET_CHILD', 15],
    ['S-RL', 'JACKET_ADULT', 20],
    ['S-SB', 'JACKET_CHILD', 12], ['S-SB', 'BLANKET', 20],
  ] as [string, Item, number][],
  bundles: [
    ['P-HOSTEL', 'BLANKET', 10, 6], ['P-HOSTEL', 'JACKET_CHILD', 5, 3], ['P-HOSTEL', 'THERMAL', 10, 1],
    ['P-ADMIN', 'BLANKET', 10, 5], ['P-ADMIN', 'JACKET_ADULT', 5, 4],
    ['P-GURUDWARA', 'BLANKET', 10, 6], ['P-GURUDWARA', 'THERMAL', 10, 2], ['P-GURUDWARA', 'JACKET_CHILD', 5, 2],
  ] as [string, Item, number, number][],
  volunteers: ['Ravi', 'Aisha', 'Kabir', 'Meera', 'Arjun', 'Sana'],
  /** Seeded forecast for offline demos only, labelled as such in the UI. */
  seededLows: { 'S-KG': 5, 'S-YP': 4, 'S-JM': 6, 'S-RL': 6, 'S-SB': 5 } as Record<string, number>,
};

/** A made-up donation in the demo drive, labelled as demo data wherever it shows. */
export const DEMO_DONATION_CODE = 'D-DEMO-2026';

export function demoProfiles(): Profile[] {
  return [
    { userId: 'demo-coordinator', role: 'coordinator', name: 'Neha (coordinator)' },
    ...DEMO.volunteers.map((name, i) => ({ userId: `demo-vol-${i + 1}`, role: 'volunteer' as const, name })),
    ...DEMO.shelters.map((s) => ({ userId: `demo-care-${s.id}`, role: 'caretaker' as const, name: `Caretaker, ${s.name}`, shelterId: s.id })),
  ];
}

export async function seedDemo(ledger: Ledger, opts: { profiles?: boolean } = {}): Promise<{ bundles: number }> {
  for (const p of DEMO.points) await ledger.putPoint({ ...p, seeded: true });
  for (const s of DEMO.shelters) await ledger.putShelter({ ...s, seeded: true });
  for (const [shelterId, item, requested] of DEMO.needs) {
    await ledger.setNeed({ shelterId, item, requested, actor: 'seed' });
  }
  // One need nobody has confirmed for a while, so the demo shows how stale needs frost over and count for less.
  await ledger.backdateNeed('S-RL', 'JACKET_ADULT', 4);
  // The gurudwara's blankets came from one donor, so the donor page has something to show: #/track/D-DEMO-2026.
  const demoDonation = await ledger.openDonation({ pointId: 'P-GURUDWARA', code: DEMO_DONATION_CODE, seeded: true });
  let n = 0;
  for (const [pointId, item, qty, count] of DEMO.bundles) {
    const donationCode = pointId === demoDonation.pointId && item === 'BLANKET' ? demoDonation.code : undefined;
    for (let i = 0; i < count; i++) {
      await ledger.logBundle({ pointId, item, qty, actor: 'seed', seeded: true, donationCode });
      n++;
    }
  }
  if (opts.profiles !== false) {
    for (const p of demoProfiles()) {
      await ledger.putProfile(p);
      if (p.role === 'volunteer') await ledger.ensureVolunteer(p.userId, p.name);
    }
  }
  return { bundles: n };
}
