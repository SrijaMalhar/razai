/**
 * One delivery through the live site, the way the app does it: signed in through Cognito, every step sent to
 * AppSync as the screens send it. The other cloud checks talk to the table directly, so they can't see a fault
 * between the app and the server. This one can.
 *
 *   npm run check:live
 *
 * Signs in with the demo accounts in .demo-accounts.local.json (written by seed:cloud). It adds one demo bundle of
 * 1 blanket to the demo drive and carries it to a shelter: coordinator logs it, a volunteer claims and scans it,
 * the caretaker's screen shows the code, the volunteer types it. Then it checks the custody seals, the books and the
 * donor page. It never prints a password, a token or the handover code.
 * To put the demo drive back exactly as seeded afterwards: npm run seed:cloud -- --reset
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signIn, signOut } from 'aws-amplify/auth';
import { generateClient } from 'aws-amplify/api';

type Account = { email: string; password: string; role: string; name: string };
type Reply = { ok?: boolean; result?: unknown; error?: { code: string; message: string } };
type Gql = { data?: Record<string, unknown>; errors?: { message: string }[] };

const VIEW = `query View($op: String!, $input: AWSJSON) { view(op: $op, input: $input) }`;
const ACT = `mutation Act($op: String!, $input: AWSJSON) { act(op: $op, input: $input) }`;

const outputs = JSON.parse(readFileSync('amplify_outputs.json', 'utf8')) as Record<string, unknown> & { custom?: { donorLookupUrl?: string } };
Amplify.configure(outputs);
const client = generateClient();

let failures = 0;
const ok = (what: string, detail = '') => console.log(`  ok    ${what}${detail ? `: ${detail}` : ''}`);
const bad = (what: string, detail = '') => {
  failures++;
  console.log(`  FAIL  ${what}${detail ? `: ${detail}` : ''}`);
};

class StepFailed extends Error {}

/** Send an operation exactly as src/api/aws.ts does, and time it. */
async function call<T>(kind: 'view' | 'act', op: string, input: Record<string, unknown> = {}): Promise<{ result: T; ms: number }> {
  const started = Date.now();
  let res: Gql;
  try {
    res = (await client.graphql({ query: kind === 'view' ? VIEW : ACT, variables: { op, input: JSON.stringify(input) } })) as Gql;
  } catch (e) {
    const msg = (e as Gql)?.errors?.[0]?.message ?? (e instanceof Error ? e.message : String(e));
    throw new StepFailed(`${op}: AppSync said ${msg}`);
  }
  const raw = res.data?.[kind];
  const body = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Reply | undefined;
  if (!body?.ok) throw new StepFailed(`${op}: ${body?.error?.code ?? 'no reply'} ${body?.error?.message ?? ''}`.trim());
  return { result: body.result as T, ms: Date.now() - started };
}

async function as(account: Account) {
  await signOut().catch(() => undefined);
  const r = await signIn({ username: account.email, password: account.password });
  if (!r.isSignedIn) throw new StepFailed(`${account.name} could not sign in (next step: ${r.nextStep.signInStep})`);
  const s = await fetchAuthSession();
  if (!s.tokens?.idToken) throw new StepFailed(`${account.name} signed in but got no token`);
}

async function step<T>(what: string, run: () => Promise<{ result: T; ms: number }>, detail?: (r: T) => string): Promise<T> {
  try {
    const { result, ms } = await run();
    ok(what, `${detail ? `${detail(result)}, ` : ''}${ms} ms`);
    return result;
  } catch (e) {
    bad(what, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

interface Dashboard {
  snapshot: {
    shelters: { id: string; name: string }[];
    points: { id: string; name: string }[];
    needs: { shelterId: string; item: string; remaining: number }[];
  };
  balance: { ok: boolean; violations: string[] };
}

async function main() {
  let accounts: Account[];
  try {
    accounts = JSON.parse(readFileSync('.demo-accounts.local.json', 'utf8')) as Account[];
  } catch {
    console.error('No .demo-accounts.local.json here. Run npm run seed:cloud first; it writes the demo sign-ins to that file.');
    process.exit(1);
  }
  const coordinator = accounts.find((a) => a.role === 'coordinator');
  const volunteer = accounts.find((a) => a.role === 'volunteer');
  if (!coordinator || !volunteer) throw new Error('The demo accounts file has no coordinator or no volunteer.');

  console.log('\nCoordinator, at the desk');
  await as(coordinator);
  const dash = await step('Dashboard (query)', () => call<Dashboard>('view', 'dashboard'), (d) => `${d.snapshot.shelters.length} shelters`);
  const target = dash.snapshot.needs.find((n) => n.item === 'BLANKET' && n.remaining >= 1 && accounts.some((a) => a.role === 'caretaker' && a.name === `Caretaker, ${dash.snapshot.shelters.find((s) => s.id === n.shelterId)?.name}`));
  const point = dash.snapshot.points[0];
  if (!target || !point) throw new StepFailed('No shelter in the demo drive still needs a blanket, or there is no desk. Run npm run seed:cloud -- --reset.');
  const shelter = dash.snapshot.shelters.find((s) => s.id === target.shelterId)!;
  const caretaker = accounts.find((a) => a.name === `Caretaker, ${shelter.name}`)!;

  // The guard that let today's bug through, checked both ways.
  try {
    await call('view', 'logBundle', {});
    bad('A change sent as a query is refused', 'it was accepted');
  } catch (e) {
    String((e as Error).message).includes('send it as a mutation') ? ok('A change sent as a query is refused') : bad('A change sent as a query is refused', (e as Error).message);
  }
  await step('Custody audit (query)', () => call<{ broken: unknown[]; steps: number }>('view', 'auditCustody'), (a) => `${a.steps} steps, ${a.broken.length} changed`);
  const donation = await step('Open a donation (mutation)', () => call<{ code: string }>('act', 'openDonation', { pointId: point.id }), (d) => d.code);
  const logged = await step(
    'Log 1 blanket at the desk (mutation)',
    () => call<{ id: string }>('act', 'logBundle', { pointId: point.id, item: 'BLANKET', qty: 1, donationCode: donation.code, requestId: randomUUID() }),
    (b) => `${b.id} at ${point.name}`,
  );

  console.log(`\nVolunteer, taking it to ${shelter.name}`);
  await as(volunteer);
  const runs = await step('My runs (query)', () => call<{ active?: { id: string }; available: boolean }>('view', 'myRuns'), (r) => (r.active ? `already holding ${r.active.id}` : 'free'));
  if (runs.active) throw new StepFailed(`${volunteer.name} already holds ${runs.active.id}. Finish or release it in the app, or reseed, then run this again.`);
  if (!runs.available) await step('Switch on "I can ride now" (mutation)', () => call('act', 'setAvailable', { available: true }));
  await step('Claim (mutation)', () => call<{ holdExpiresAt: string }>('act', 'claim', { bundleId: logged.id, shelterId: shelter.id, requestId: randomUUID() }), () => 'held for 20 minutes');
  await step('Scan the label (mutation)', () => call<{ state: string }>('act', 'pickup', { bundleId: logged.id, scannedId: logged.id, requestId: randomUUID() }), (b) => b.state);

  console.log(`\nCaretaker at ${shelter.name}`);
  await as(caretaker);
  const incoming = await step('Incoming (query)', () => call<{ incoming: { bundleId: string; code: string; etaAt?: string }[] }>('view', 'incoming'), (r) => `${r.incoming.length} on the way`);
  const mine = incoming.incoming.find((i) => i.bundleId === logged.id);
  if (!mine) throw new StepFailed(`${logged.id} is not in ${shelter.name}'s incoming list`);
  ok('The caretaker sees the bundle and its code', mine.etaAt ? 'with an arrival time' : 'no arrival time');

  console.log('\nVolunteer, at the gate');
  await as(volunteer);
  await step('Type the caretaker\'s code (mutation)', () => call<{ state: string }>('act', 'verify', { bundleId: logged.id, code: mine.code, requestId: randomUUID() }), (b) => b.state);

  console.log('\nCoordinator, checking');
  await as(coordinator);
  await step('Custody of this bundle (query)', () => call<{ intact: boolean; steps: number }>('view', 'custody', { bundleId: logged.id }), (c) => {
    if (!c.intact) throw new StepFailed('the chain of custody does not check out');
    return `${c.steps} sealed steps, intact`;
  });
  const after = await step('The books balance (query)', () => call<Dashboard>('view', 'dashboard'), (d) => (d.balance.ok ? 'every item accounted for' : d.balance.violations.join('; ')));
  if (!after.balance.ok) bad('Balance', after.balance.violations.join('; '));
  await signOut().catch(() => undefined);

  console.log('\nDonor, no sign-in');
  const url = outputs.custom?.donorLookupUrl;
  if (!url) bad('Donor page', 'no donorLookupUrl in amplify_outputs.json');
  else {
    const body = (await (await fetch(`${url}?code=${donation.code}`)).json()) as { ok: boolean; result?: { bundles: { id: string; stage: string; custody: { intact: boolean } }[] } };
    const b = body.result?.bundles.find((x) => x.id === logged.id);
    b?.stage === 'DELIVERED' && b.custody.intact ? ok('Donor page', `${donation.code} shows it delivered, seals intact`) : bad('Donor page', JSON.stringify(b ?? body));
  }
}

main()
  .catch((e) => {
    if (!(e instanceof StepFailed)) bad('Stopped', e instanceof Error ? e.message : String(e));
    else if (!failures) bad('Stopped', e.message);
  })
  .finally(() => {
    console.log(failures ? `\n${failures} problem(s). The first one is where it stopped.` : '\nOne delivery went through the live site end to end. To restore the demo drive exactly: npm run seed:cloud -- --reset');
    process.exit(failures ? 1 : 0);
  });
