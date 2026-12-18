/**
 * Is the deployed drive healthy? One command after a deploy, and again before recording the demo.
 *
 *   npm run check:cloud              read-only checks
 *   npm run check:cloud -- --rush    also run the rush test against the real table (demo data only)
 *
 * Uses your own AWS credentials (AWS_PROFILE or the default chain) and amplify_outputs.json.
 * It never prints a password, token or donor email. Each line says what it checked and what it found.
 */
import { readFileSync } from 'node:fs';
import { DescribeContinuousBackupsCommand, DescribeTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ListSchedulesCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import { ListSubscriptionsByTopicCommand, SNSClient } from '@aws-sdk/client-sns';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { DEMO_DONATION_CODE, Ledger, OpenMeteoForecasts, checkBalance, needStatus, rushTest } from '@razai/core';

type Outputs = {
  auth?: { user_pool_id?: string; aws_region?: string };
  data?: { url?: string };
  custom?: {
    ledgerTable?: string;
    region?: string;
    telegramWebhookUrl?: string;
    telegramSecretArn?: string;
    holdScheduleGroup?: string;
    receiptsTopicArn?: string;
    dashboardName?: string;
    donorLookupUrl?: string;
  };
};

let failures = 0;
const ok = (what: string, detail = '') => console.log(`  ok    ${what}${detail ? `: ${detail}` : ''}`);
const warn = (what: string, detail = '') => console.log(`  note  ${what}${detail ? `: ${detail}` : ''}`);
const bad = (what: string, detail = '') => {
  failures++;
  console.log(`  FAIL  ${what}${detail ? `: ${detail}` : ''}`);
};
const why = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

async function section(title: string, run: () => Promise<void>) {
  console.log(`\n${title}`);
  try {
    await run();
  } catch (e) {
    bad(`could not check ${title.toLowerCase()}`, why(e));
  }
}

async function main() {
  let outputs: Outputs;
  try {
    outputs = JSON.parse(readFileSync('amplify_outputs.json', 'utf8')) as Outputs;
  } catch {
    console.error('No amplify_outputs.json here. Deploy first, then run: npx ampx generate outputs --branch main --app-id <your app id>');
    process.exit(1);
  }
  const c = outputs.custom ?? {};
  const region = c.region ?? outputs.auth?.aws_region ?? 'ap-south-1';
  const table = c.ledgerTable;
  console.log(`Razai on AWS, region ${region}`);
  if (!table) {
    console.error('amplify_outputs.json has no custom.ledgerTable. Deploy the latest backend, then generate outputs again.');
    process.exit(1);
  }

  const ddb = new DynamoDBClient({ region });
  const doc = DynamoDBDocumentClient.from(ddb, { marshallOptions: { removeUndefinedValues: true } });
  const forecasts = new OpenMeteoForecasts();
  const ledger = new Ledger({ doc, table, forecasts: () => forecasts.cached() });
  const now = new Date().toISOString();

  await section('Front door', async () => {
    outputs.data?.url ? ok('AppSync API', new URL(outputs.data.url).host) : bad('AppSync API', 'no data.url in amplify_outputs.json');
    outputs.auth?.user_pool_id ? ok('Cognito user pool', outputs.auth.user_pool_id) : bad('Cognito user pool', 'missing');
  });

  await section('Ledger table', async () => {
    const t = (await ddb.send(new DescribeTableCommand({ TableName: table }))).Table;
    t?.TableStatus === 'ACTIVE' ? ok('DynamoDB table', `${table} is ACTIVE`) : bad('DynamoDB table', `status ${t?.TableStatus}`);
    t?.StreamSpecification?.StreamEnabled
      ? ok('Stream for live updates', t.StreamSpecification.StreamViewType ?? '')
      : bad('Stream for live updates', 'not enabled, so screens and receipts will not update');
    const pitr = await ddb
      .send(new DescribeContinuousBackupsCommand({ TableName: table }))
      .then((r) => r.ContinuousBackupsDescription?.PointInTimeRecoveryDescription?.PointInTimeRecoveryStatus)
      .catch((e) => `not readable (${why(e)})`);
    pitr === 'ENABLED' ? ok('Point-in-time recovery') : warn('Point-in-time recovery', pitr ?? 'unknown');
  });

  await section('Drive', async () => {
    const snap = await ledger.snapshot();
    const demo = snap.bundles.filter((b) => b.seeded).length;
    const testers = snap.volunteers.filter((v) => v.id.startsWith('test-')).length;
    const people = `${snap.volunteers.length - testers} volunteers${testers ? ` (plus ${testers} rush test volunteers)` : ''}`;
    ok('Contents', `${snap.shelters.length} shelters, ${snap.points.length} collection points, ${snap.bundles.length} bundles (${demo} demo), ${people}`);
    if (!snap.bundles.length) warn('No bundles yet', 'run npm run seed:cloud for the demo drive');

    const balance = checkBalance(snap);
    const t = balance.totals;
    const line = `donated ${t.donated} = available ${t.available} + reserved ${t.reserved} + on the way ${t.inTransit} + handed over ${t.handedOver} + verified ${t.verified}`;
    balance.ok ? ok('Stock balances', line) : bad('Stock does not balance', balance.violations.join('; '));

    const frosted = snap.needs.filter((n) => n.remaining > 0 && needStatus(n, now) === 'NEEDS_RECONFIRMATION');
    frosted.length
      ? ok('Frost', `${frosted.length} open ${frosted.length === 1 ? 'need' : 'needs'} not confirmed for over 3 h, shown frosted on the coordinator screen`)
      : warn('Frost', 'every open need was confirmed in the last 3 h, so nothing is frosted yet');
  });

  await section('Hold timers', async () => {
    const held = (await ledger.snapshot()).bundles.filter((b) => b.state === 'RESERVED');
    if (!c.holdScheduleGroup) return warn('EventBridge schedules', 'no holdScheduleGroup in amplify_outputs.json (older deploy)');
    const scheduler = new SchedulerClient({ region });
    const names = new Set<string>();
    let next: string | undefined;
    do {
      const page = await scheduler.send(new ListSchedulesCommand({ GroupName: c.holdScheduleGroup, NextToken: next }));
      for (const s of page.Schedules ?? []) if (s.Name) names.add(s.Name);
      next = page.NextToken;
    } while (next);
    const missing = held.filter((b) => !names.has(`hold-${b.id}`));
    if (!held.length) ok('EventBridge schedules', `no bundle is on hold right now (${names.size} schedules in the group)`);
    else if (!missing.length) ok('EventBridge schedules', `all ${held.length} holds have a schedule that frees them on time`);
    else warn('EventBridge schedules', `${missing.length} of ${held.length} holds have no schedule; the 5-minute sweep will still free them`);
  });

  await section('Donor receipts', async () => {
    if (!c.receiptsTopicArn) return warn('SNS topic', 'no receiptsTopicArn in amplify_outputs.json (older deploy)');
    const subs = (await new SNSClient({ region }).send(new ListSubscriptionsByTopicCommand({ TopicArn: c.receiptsTopicArn }))).Subscriptions ?? [];
    const email = subs.filter((s) => s.Protocol === 'email');
    const pending = email.filter((s) => s.SubscriptionArn === 'PendingConfirmation').length;
    if (!email.length) warn('Receipts', 'no donor has left an email yet');
    else ok('Receipts', `${email.length - pending} confirmed donor emails, ${pending} waiting for the donor to click the confirmation link`);
  });

  await section('Telegram voice notes', async () => {
    if (!c.telegramSecretArn) return bad('Bot secret', 'no telegramSecretArn in amplify_outputs.json');
    const raw = (await new SecretsManagerClient({ region }).send(new GetSecretValueCommand({ SecretId: c.telegramSecretArn }))).SecretString ?? '{}';
    const secret = JSON.parse(raw) as { botToken?: string; webhookSecret?: string };
    secret.botToken ? ok('Bot token', 'set in Secrets Manager') : warn('Bot token', 'not set yet: run npm run telegram:setup');
    secret.webhookSecret ? ok('Webhook secret', 'generated') : bad('Webhook secret', 'missing');
    c.telegramWebhookUrl ? ok('Webhook URL', new URL(c.telegramWebhookUrl).host) : bad('Webhook URL', 'missing');
  });

  await section('Public pages (no sign-in)', async () => {
    if (!c.donorLookupUrl) return bad('Lookup URL', 'no donorLookupUrl in amplify_outputs.json: deploy the latest backend');
    const wrong = await fetch(`${c.donorLookupUrl}?code=D-ZZZZ-ZZZZ`);
    wrong.status === 404 ? ok('Unknown code', 'answered "no donation has that code"') : bad('Unknown code', `HTTP ${wrong.status}`);
    const demo = await fetch(`${c.donorLookupUrl}?code=${DEMO_DONATION_CODE}`);
    const body = (await demo.json()) as { ok: boolean; result?: { bundles: unknown[] } };
    if (body.ok) ok('Demo donation', `${DEMO_DONATION_CODE}: ${body.result?.bundles.length ?? 0} bundles`);
    else warn('Demo donation', `${DEMO_DONATION_CODE} not found: run npm run seed:cloud -- --reset to add it`);
    const night = (await (await fetch(`${c.donorLookupUrl}?report=night`)).json()) as {
      ok: boolean;
      result?: { totals: { verified: number }; custody: { bundles: number; steps: number; broken: number } };
    };
    if (!night.ok || !night.result) bad('Night report', 'did not answer');
    else if (night.result.custody.broken) bad('Chain of custody', `${night.result.custody.broken} bundles have a history that was changed`);
    else ok('Night report and seals', `${night.result.totals.verified} items confirmed; ${night.result.custody.steps} custody steps over ${night.result.custody.bundles} bundles, none changed`);
    const post = await fetch(c.donorLookupUrl, { method: 'POST' });
    post.status >= 400 ? ok('Read only', `POST refused (HTTP ${post.status})`) : bad('Read only', `POST answered HTTP ${post.status}`);
  });

  if (c.dashboardName) {
    console.log(`\nDashboard: https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#dashboards/dashboard/${c.dashboardName}`);
  }

  if (process.argv.includes('--rush')) {
    await section('Rush test on the real table', async () => {
      const snap = await ledger.snapshot();
      const fc = await forecasts.get(snap.shelters).catch(() => ({}));
      const r = await rushTest(ledger, { volunteers: 50, now: () => new Date().toISOString(), forecasts: fc, runId: `cli${Date.now().toString(36).slice(-4)}` });
      const line = `${r.volunteers} volunteers, ${r.taps} taps, ${r.won} won, ${r.lostRace} told someone else got it first, ${r.ms} ms`;
      if (r.claimMs.p50) ok('Claim time inside the API', `p50 ${r.claimMs.p50} ms, p99 ${r.claimMs.p99} ms, slowest ${r.claimMs.max} ms`);
      if (r.naive) ok('Same first wave without the transaction', `${r.naive.told} people told "yours" for ${r.naive.bundles} bundles, ${r.naive.doubleBooked} double-booked (throwaway copies)`);
      r.doubleBooked === 0 && r.overPromised === 0 && r.balancedDuring && r.balancedAfter
        ? ok('Rush test', `${line}; 0 double-booked, 0 over-promised, stock balanced; ${r.released} test holds given back`)
        : bad('Rush test', `${line}; double-booked ${r.doubleBooked}, over-promised ${r.overPromised}, balanced ${r.balancedDuring}/${r.balancedAfter}`);
    });
  }

  console.log(failures ? `\n${failures} check(s) failed.` : '\nEverything checked is working.');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(why(e));
  process.exit(1);
});
