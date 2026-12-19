/**
 * Seed the deployed AWS backend with the demo drive and demo accounts.
 *
 *   npx ampx sandbox            (or deploy through Amplify Hosting, then download amplify_outputs.json)
 *   npm run seed:cloud           add demo data and accounts
 *   npm run seed:cloud -- --reset   wipe the drive first (keeps accounts)
 *
 * Uses your own AWS credentials (AWS_PROFILE or the default chain). Passwords are generated here and
 * written to .demo-accounts.local.json, which git ignores. They are never printed.
 * Every shelter, need and bundle it creates is marked as demo data in the app.
 */
import { writeFileSync } from 'node:fs';
import { DEMO, seedDemo, type Profile } from '@razai/core';
import { ensureUser, ledger, password, poolId, region, table, wipeDrive } from './cloud-admin.js';

const ACCOUNTS: { key: string; name: string; role: Profile['role']; shelterId?: string }[] = [
  { key: 'coordinator', name: 'Neha (coordinator)', role: 'coordinator' },
  ...DEMO.volunteers.slice(0, 3).map((name) => ({ key: `volunteer-${name.toLowerCase()}`, name, role: 'volunteer' as const })),
  ...DEMO.shelters.map((s) => ({ key: `caretaker-${s.id.toLowerCase()}`, name: `Caretaker, ${s.name}`, role: 'caretaker' as const, shelterId: s.id })),
];

async function main() {
  console.log(`Table ${table}, user pool ${poolId}, region ${region}`);
  if (process.argv.includes('--reset')) await wipeDrive();
  const { bundles } = await seedDemo(ledger, { profiles: false });
  console.log(`Seeded the demo drive: ${DEMO.shelters.length} shelters, ${bundles} bundles (all marked as demo data).`);

  const saved: { email: string; password: string; role: string; name: string }[] = [];
  for (const a of ACCOUNTS) {
    const email = `razai-demo+${a.key}@example.com`;
    const pw = password();
    const sub = await ensureUser(email, pw, a.role);
    await ledger.putProfile({ userId: sub, role: a.role, name: a.name, shelterId: a.shelterId });
    if (a.role === 'volunteer') await ledger.ensureVolunteer(sub, a.name);
    saved.push({ email, password: pw, role: a.role, name: a.name });
    console.log(`  ${a.role.padEnd(11)} ${email}`);
  }
  writeFileSync('.demo-accounts.local.json', JSON.stringify(saved, null, 2));
  console.log('Passwords saved to .demo-accounts.local.json (git ignores this file).');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
