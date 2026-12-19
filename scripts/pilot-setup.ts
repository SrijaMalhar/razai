/**
 * Set the deployed app up for a real drive: your collection desk, the real shelter(s) and your team's accounts.
 *
 *   cp pilot.example.json pilot.local.json      then put your own places and team in it
 *   npm run pilot:setup -- --reset               replaces the demo drive with yours (accounts are kept)
 *
 * Nothing it writes is marked as demo data, so the app, the donor page and the night report show it as real.
 * Bundles are not created here: log them at the desk in the app on the night, like any drive.
 * Passwords go to .pilot-accounts.local.json, which git ignores. They are never printed.
 * To bring the demo back afterwards (screenshot the night report first): npm run seed:cloud -- --reset
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { checkPilotPlan, ITEMS, pilotSignIn, type PilotPlan } from '@razai/core';
import { ensureUser, ledger, password, region, table, wipeDrive } from './cloud-admin.js';

const file = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'pilot.local.json';

async function main() {
  if (!existsSync(file)) {
    console.error(`No ${file} yet. Copy pilot.example.json to ${file} and put your own desk, shelters and team in it.`);
    process.exit(1);
  }
  let plan: PilotPlan;
  try {
    plan = JSON.parse(readFileSync(file, 'utf8')) as PilotPlan;
  } catch (e) {
    console.error(`${file} is not valid JSON: ${(e as Error).message}`);
    process.exit(1);
  }
  const problems = checkPilotPlan(plan);
  if (problems.length) {
    console.error(`${file} needs fixing before anything is written:`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  if (!process.argv.includes('--reset')) {
    console.error('This replaces the demo drive with your real one. Run it again with --reset to go ahead:');
    console.error('  npm run pilot:setup -- --reset');
    process.exit(1);
  }

  console.log(`Table ${table}, region ${region}`);
  await wipeDrive();
  for (const p of plan.points) await ledger.putPoint({ id: p.id, name: p.name.trim(), lat: p.lat, lng: p.lng, seeded: false });
  for (const s of plan.shelters) {
    await ledger.putShelter({
      id: s.id, name: s.name.trim(), area: s.area.trim(), lat: s.lat, lng: s.lng, capacity: s.capacity, occupancy: s.occupancy,
      hasChildren: !!s.hasChildren, hasElderly: !!s.hasElderly, seeded: false,
    });
    for (const item of ITEMS) {
      const n = s.needs?.[item];
      if (n) await ledger.setNeed({ shelterId: s.id, item, requested: n, actor: 'setup', via: 'entered at setup from the caretaker' });
    }
  }
  console.log(`Your drive: ${plan.points.length} desk(s), ${plan.shelters.length} shelter(s).`);

  const saved: { email: string; password: string; role: string; name: string }[] = [];
  for (const [i, person] of plan.people.entries()) {
    const email = pilotSignIn(person, i);
    const pw = password();
    const sub = await ensureUser(email, pw, person.role);
    await ledger.putProfile({ userId: sub, role: person.role, name: person.name.trim(), shelterId: person.shelterId });
    if (person.role === 'volunteer') await ledger.ensureVolunteer(sub, person.name.trim());
    saved.push({ email, password: pw, role: person.role, name: person.name.trim() });
    console.log(`  ${person.role.padEnd(11)} ${person.name.trim()}`);
  }
  writeFileSync('.pilot-accounts.local.json', JSON.stringify(saved, null, 2));
  console.log('Sign-ins and passwords saved to .pilot-accounts.local.json (git ignores this file). Hand each person their own.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
