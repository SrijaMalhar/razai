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
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { DEMO, Ledger, seedDemo, type Profile } from '@razai/core';

const outputs = JSON.parse(readFileSync('amplify_outputs.json', 'utf8')) as {
  auth: { user_pool_id: string; aws_region: string };
  custom?: { ledgerTable?: string; region?: string };
};
const table = outputs.custom?.ledgerTable;
if (!table) throw new Error('amplify_outputs.json has no custom.ledgerTable. Deploy the latest backend first.');
const region = outputs.custom?.region ?? outputs.auth.aws_region;
const poolId = outputs.auth.user_pool_id;

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), { marshallOptions: { removeUndefinedValues: true } });
const cognito = new CognitoIdentityProviderClient({ region });
const ledger = new Ledger({ doc, table });

const ACCOUNTS: { key: string; name: string; role: Profile['role']; shelterId?: string }[] = [
  { key: 'coordinator', name: 'Neha (coordinator)', role: 'coordinator' },
  ...DEMO.volunteers.slice(0, 3).map((name) => ({ key: `volunteer-${name.toLowerCase()}`, name, role: 'volunteer' as const })),
  ...DEMO.shelters.map((s) => ({ key: `caretaker-${s.id.toLowerCase()}`, name: `Caretaker, ${s.name}`, role: 'caretaker' as const, shelterId: s.id })),
];

function password(): string {
  // Meets the default Cognito policy: upper, lower, digit, symbol, 8+.
  return `Rz-${randomBytes(9).toString('base64url')}a7!`;
}

async function wipeDrive() {
  let removed = 0;
  let start: Record<string, unknown> | undefined;
  do {
    const page = await doc.send(new ScanCommand({ TableName: table, ProjectionExpression: 'PK, SK', ExclusiveStartKey: start }));
    const keys = (page.Items ?? []).filter((i) => !String(i.PK).startsWith('USER#'));
    for (let i = 0; i < keys.length; i += 25) {
      const chunk = keys.slice(i, i + 25);
      await doc.send(new BatchWriteCommand({ RequestItems: { [table!]: chunk.map((k) => ({ DeleteRequest: { Key: { PK: k.PK, SK: k.SK } } })) } }));
      removed += chunk.length;
    }
    start = page.LastEvaluatedKey;
  } while (start);
  console.log(`Removed ${removed} drive items (accounts kept).`);
}

async function ensureUser(email: string, pw: string, group: string): Promise<string> {
  try {
    await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: poolId,
        Username: email,
        MessageAction: 'SUPPRESS',
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
        ],
      }),
    );
  } catch (e) {
    if (!(e instanceof UsernameExistsException)) throw e;
  }
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: poolId, Username: email, Password: pw, Permanent: true }));
  await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: email, GroupName: group }));
  const user = await cognito.send(new AdminGetUserCommand({ UserPoolId: poolId, Username: email }));
  const sub = user.UserAttributes?.find((a) => a.Name === 'sub')?.Value;
  if (!sub) throw new Error(`No sub for ${email}`);
  return sub;
}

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
