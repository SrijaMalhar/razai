/**
 * One delivery through the live site, the way the app does it: signed in through Cognito, every step sent to
 * AppSync as the screens send it. The other cloud checks talk to the table directly, so they can't see a fault
 * between the app and the server. This one can.
 *
 *   npm run check:live
 *   npm run check:live -- --notices    only check that live change notices reach a signed-in screen (writes nothing)
 *
 * Signs in with the demo accounts in .demo-accounts.local.json (written by seed:cloud). It adds three 1-blanket demo
 * bundles to the demo drive: one carried to a shelter (log, claim, scan, the caretaker's code, deliver), one whose
 * shelter fills up mid-ride so the stream suggests a re-route, and one given back. Along the way it checks the live
 * change notices, the hold timer (with AWS credentials), the custody seals, the books, the donor page and that the
 * Telegram webhook refuses strangers. The need it lowers is put back. It never prints a password, token or code.
 * To put the demo drive back exactly as seeded afterwards: npm run seed:cloud -- --reset
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { rootFrom, sealOf, type DonationView } from '@razai/core';
import { Amplify } from 'aws-amplify';
import { fetchAuthSession, signIn, signOut } from 'aws-amplify/auth';
import { generateClient } from 'aws-amplify/api';
import { Hub } from 'aws-amplify/utils';

type Account = { email: string; password: string; role: string; name: string };
type Reply = { ok?: boolean; result?: unknown; error?: { code: string; message: string } };
type Gql = { data?: Record<string, unknown>; errors?: { message: string }[] };

const VIEW = `query View($op: String!, $input: AWSJSON) { view(op: $op, input: $input) }`;
const ACT = `mutation Act($op: String!, $input: AWSJSON) { act(op: $op, input: $input) }`;

const outputs = JSON.parse(readFileSync('amplify_outputs.json', 'utf8')) as Record<string, unknown> & {
  auth?: { aws_region?: string };
  custom?: { donorLookupUrl?: string; holdScheduleGroup?: string; region?: string; telegramWebhookUrl?: string };
};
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


const ON_CHANGE = `subscription OnChange { onChange { driveId kind at bundleId shelterId } }`;
type Change = { kind: string; bundleId?: string; shelterId?: string; ms: number };

/** Listen on the same subscription the screens use; every notice is kept with how long after start it came. */
function listen() {
  const started = Date.now();
  const seen: Change[] = [];
  const waiting: { match: (c: Change) => boolean; done: (c?: Change) => void }[] = [];
  let failure: string | undefined;
  // A subscription takes a second or two to connect; a change made before then is never heard. Wait for it.
  let connected!: () => void;
  const ready = new Promise<void>((r) => (connected = r));
  const stopHub = Hub.listen('api', ({ payload }) => {
    const p = payload as { event?: string; data?: { connectionState?: string } };
    if (p.event === 'ConnectionStateChange' && p.data?.connectionState === 'Connected') connected();
  });
  const sub = (client.graphql({ query: ON_CHANGE }) as unknown as {
    subscribe(o: { next: (v: Gql) => void; error: (e: unknown) => void }): { unsubscribe(): void };
  }).subscribe({
    next: (v) => {
      const c = v.data?.onChange as Omit<Change, 'ms'> | undefined;
      if (!c) return;
      const change = { ...c, ms: Date.now() - started };
      seen.push(change);
      for (const w of waiting.splice(0)) (w.match(change) ? w.done(change) : waiting.push(w));
    },
    error: (e) => {
      const errs = (e as { error?: { errors?: { message?: string }[] }; errors?: { message?: string }[] })?.error?.errors ?? (e as { errors?: { message?: string }[] })?.errors;
      failure = errs?.map((x) => x.message).join('; ') || (e instanceof Error ? e.message : JSON.stringify(e));
    },
  });
  return {
    first: (match: (c: Change) => boolean, timeoutMs: number) =>
      new Promise<Change | undefined>((done) => {
        const hit = seen.find(match);
        if (hit) return done(hit);
        waiting.push({ match, done });
        setTimeout(() => done(undefined), timeoutMs);
      }),
    stop: () => {
      stopHub();
      sub.unsubscribe();
    },
    error: () => failure,
    ready: () => Promise.race([ready, sleep(8_000)]),
  };
}

const PUBLISH = `mutation P($driveId: String!, $kind: String!, $at: String!) { publishChange(driveId: $driveId, kind: $kind, at: $at) { driveId kind at bundleId shelterId } }`;

/**
 * Where do live notices stop? Signed in as the coordinator (the one person allowed to call publishChange directly),
 * subscribe, then publish a notice by hand. If it arrives, the subscription works and the fault is in what the
 * Lambdas send; if it doesn't, the subscription itself is the problem.
 */
async function noticeProbe() {
  const heard = listen();
  await heard.ready();
  const t = Date.now();
  try {
    await client.graphql({ query: PUBLISH, variables: { driveId: 'default', kind: 'check-live', at: new Date().toISOString() } });
    ok('Publish a notice by hand (coordinator)', `${Date.now() - t} ms`);
  } catch (e) {
    bad('Publish a notice by hand (coordinator)', (e as Gql)?.errors?.[0]?.message ?? String(e));
  }
  const got = await heard.first((c) => c.kind === 'check-live', 10_000);
  got ? ok('The subscription hears it', `after ${got.ms} ms`) : bad('The subscription hears it', heard.error() ?? 'nothing within 10 s, and no error from the subscription');
  heard.stop();
}

/** The same, for a notice the API Lambda sends after a write (signed with its IAM role), using a write that changes nothing. */
async function lambdaNoticeProbe(volunteer: Account) {
  await as(volunteer);
  const heard = listen();
  await heard.ready();
  const t = Date.now();
  await step('A write that changes nothing: "I can ride now" on (mutation)', () => call('act', 'setAvailable', { available: true }));
  const got = await heard.first((c) => c.kind === 'setAvailable', 15_000);
  got ? ok('The API\'s notice reaches the screen', `after ${Date.now() - t} ms`) : bad('The API\'s notice reaches the screen', heard.error() ?? 'nothing within 15 s');
  heard.stop();
}

/** The hold's own timer on EventBridge Scheduler. Needs AWS credentials (aws login); skipped without them. */
async function holdTimer(bundleId: string, shouldExist: boolean, gone = 'Hold timer removed at pickup') {
  const group = outputs.custom?.holdScheduleGroup;
  if (!group) return console.log('  note  Hold timer: no holdScheduleGroup in amplify_outputs.json');
  const { SchedulerClient, GetScheduleCommand } = await import('@aws-sdk/client-scheduler');
  const scheduler = new SchedulerClient({ region: outputs.custom?.region ?? outputs.auth?.aws_region });
  try {
    const s = await scheduler.send(new GetScheduleCommand({ Name: `hold-${bundleId}`, GroupName: group }));
    shouldExist ? ok('Hold timer set on EventBridge Scheduler', s.ScheduleExpression ?? '') : bad(gone, 'still scheduled');
  } catch (e) {
    const name = (e as Error).name;
    if (name === 'ResourceNotFoundException') shouldExist ? bad('Hold timer set on EventBridge Scheduler', 'no schedule for this hold') : ok(gone);
    else console.log(`  note  Hold timer not checked (${name}: sign in with aws login to include it)`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  await noticeProbe();
  if (process.argv.includes('--notices')) return lambdaNoticeProbe(volunteer);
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
  const heard = listen();
  await heard.ready();
  await step('Claim (mutation)', () => call<{ holdExpiresAt: string }>('act', 'claim', { bundleId: logged.id, shelterId: shelter.id, requestId: randomUUID() }), () => 'held for 20 minutes');
  const notice = await heard.first((c) => c.bundleId === logged.id, 15_000);
  notice ? ok('Open screens hear about it (subscription)', `"${notice.kind}" after ${notice.ms} ms`) : bad('Open screens hear about it (subscription)', heard.error() ?? 'no change notice within 15 s');
  heard.stop();
  await holdTimer(logged.id, true);
  await step('Scan the label (mutation)', () => call<{ state: string }>('act', 'pickup', { bundleId: logged.id, scannedId: logged.id, requestId: randomUUID() }), (b) => b.state);
  await holdTimer(logged.id, false);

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
    const body = (await (await fetch(`${url}?code=${donation.code}`)).json()) as { ok: boolean; result?: DonationView };
    const b = body.result?.bundles.find((x) => x.id === logged.id);
    b?.stage === 'DELIVERED' && b.custody.intact ? ok('Donor page', `${donation.code} shows it delivered, seals intact`) : bad('Donor page', JSON.stringify(b ?? body));
    // What the donor's phone does: recompute every seal from the steps, then walk up to the drive root.
    const chain = b?.chain ?? [];
    let prev = '';
    const sealsHold = chain.length > 0 && chain.every((s) => {
      const okStep = s.prev === prev && sealOf(prev, s) === s.seal;
      prev = s.seal;
      return okStep;
    });
    const root = body.result?.root?.root;
    const lands = !!(root && b?.proof && sealsHold && rootFrom(b.id, prev, b.proof) === root);
    sealsHold && lands
      ? ok('Donor proof', `${chain.length} seals recomputed from the public steps, ${b!.proof!.length} hashes up to a root over ${body.result!.root!.bundles} bundles`)
      : bad('Donor proof', sealsHold ? 'the path does not lead to the drive root' : 'the public steps do not recompute to their seals');
  }

  console.log(`\nA shelter fills up mid-ride (DynamoDB Streams)`);
  await as(coordinator);
  const second = await step('Log another blanket (mutation)', () => call<{ id: string }>('act', 'logBundle', { pointId: point.id, item: 'BLANKET', qty: 1, donationCode: donation.code, requestId: randomUUID() }), (x) => x.id);
  await as(volunteer);
  await step('Claim and scan it for the same shelter (mutations)', async () => {
    const t = Date.now();
    await call('act', 'claim', { bundleId: second.id, shelterId: shelter.id, requestId: randomUUID() });
    await call('act', 'pickup', { bundleId: second.id, scannedId: second.id, requestId: randomUUID() });
    return { result: null, ms: Date.now() - t };
  });
  await as(caretaker);
  const needs = await step('The caretaker\'s needs (query)', () => call<{ needs: { item: string; requested: number; remaining: number }[]; incoming: { bundleId: string; code: string }[] }>('view', 'incoming'), () => 'read');
  const blanket = needs.needs.find((n) => n.item === 'BLANKET')!;
  const lowered = blanket.requested - blanket.remaining - 1;
  try {
    await step('Lower the need below what is on the way (mutation)', () => call('act', 'setNeed', { item: 'BLANKET', requested: Math.max(0, lowered) }), () => `${blanket.requested} to ${Math.max(0, lowered)}`);
    await as(volunteer);
    let redirect: { bundleId: string; toShelterId: string } | undefined;
    const t = Date.now();
    while (!redirect && Date.now() - t < 30_000) {
      const r = await call<{ redirects: { bundleId: string; toShelterId: string }[] }>('view', 'myRuns');
      redirect = r.result.redirects.find((x) => x.bundleId === second.id);
      if (!redirect) await sleep(2_000);
    }
    if (redirect) {
      ok('The rider is offered a re-route', `to ${dash.snapshot.shelters.find((x) => x.id === redirect!.toShelterId)?.name ?? redirect.toShelterId} after ${Date.now() - t} ms`);
      await step('Keep the original route (mutation)', () => call('act', 'declineRedirect', { bundleId: second.id }));
    } else bad('The rider is offered a re-route', 'no suggestion within 30 s: check the stream Lambda');
  } finally {
    await as(caretaker);
    await step('Put the need back (mutation)', () => call('act', 'setNeed', { item: 'BLANKET', requested: blanket.requested }), () => String(blanket.requested));
  }
  const code = needs.incoming.find((i) => i.bundleId === second.id)?.code;
  await as(volunteer);
  if (code) await step('Deliver it (mutation)', () => call<{ state: string }>('act', 'verify', { bundleId: second.id, code, requestId: randomUUID() }), (x) => x.state);
  else bad('Deliver it', 'the caretaker had no code for it');

  console.log('\nGiving a run back');
  await as(coordinator);
  const third = await step('Log a third blanket (mutation)', () => call<{ id: string }>('act', 'logBundle', { pointId: point.id, item: 'BLANKET', qty: 1, donationCode: donation.code, requestId: randomUUID() }), (x) => x.id);
  await as(volunteer);
  await step('Claim it (mutation)', () => call('act', 'claim', { bundleId: third.id, shelterId: shelter.id, requestId: randomUUID() }), () => 'held');
  await step('Give it back (mutation)', () => call<boolean>('act', 'release', { bundleId: third.id }), (r) => (r ? 'back in the pool' : 'nothing to release'));
  await holdTimer(third.id, false, 'Hold timer removed when given back');
  await signOut().catch(() => undefined);

  console.log('\nPublic lab (#/lab), no sign-in');
  const labUrl = (outputs.custom as { labUrl?: string } | undefined)?.labUrl;
  if (!labUrl) console.log('  note  no labUrl in amplify_outputs.json: deploy the latest backend');
  else {
    const t0 = performance.now();
    const res = await fetch(`${labUrl}?volunteers=1000`, { method: 'POST' });
    const body = (await res.json()) as { ok: boolean; result?: import('@razai/core').LabReport; error?: { message: string } };
    const r = body.result;
    if (!body.ok || !r) bad('Run the lab', body.error?.message ?? `HTTP ${res.status}`);
    else {
      const won = r.race.taps.filter((t) => t.outcome === 'GOT_IT').length;
      won === 1 ? ok('1,000 taps on one bundle', `1 got it, ${r.race.stoppedByTransaction} stopped by the transaction, ${r.race.sawItTaken} saw it taken, p50 ${r.race.claimMs.p50} ms`) : bad('1,000 taps on one bundle', `${won} got it`);
      ok('Same taps without a transaction', `${r.race.naive?.toldYours ?? '?'} of ${r.race.naive?.taps ?? '?'} told "yours"`);
      r.fill.won === 2 && r.fill.busy?.outcome === 'VOLUNTEER_BUSY' ? ok('Shelter almost covered', `2 got runs, ${r.fill.refused} refused, a second run refused`) : bad('Shelter almost covered', `${r.fill.won} got runs`);
      r.reroute.via === 'stream' ? ok('Re-route from DynamoDB Streams', `${r.reroute.suggestions.length} offered after ${r.reroute.heardAfterMs} ms`) : bad('Re-route from DynamoDB Streams', `came back ${r.reroute.via}`);
      r.booksAfterClaims.ok && r.booksAfterReroute.ok && r.seals.changed === 0 ? ok('Books and seals', `balanced twice, ${r.seals.steps} steps sealed`) : bad('Books and seals', 'did not hold');
      ok('Sandbox deleted', `${r.cleanup.deleted} records, ${Math.round(performance.now() - t0)} ms in all`);
      const again = await fetch(`${labUrl}?volunteers=250`, { method: 'POST' });
      again.status === 429 ? ok('A second press straight after is turned away', 'HTTP 429') : bad('A second press straight after is turned away', `HTTP ${again.status}`);
    }
  }

  console.log('\nTelegram webhook');
  const hook = outputs.custom?.telegramWebhookUrl;
  if (!hook) console.log('  note  no telegramWebhookUrl in amplify_outputs.json');
  else {
    const res = await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    res.status === 401 ? ok('Refuses a message that is not from Telegram', 'HTTP 401') : bad('Refuses a message that is not from Telegram', `HTTP ${res.status}`);
  }
}

main()
  .catch((e) => {
    if (!(e instanceof StepFailed)) bad('Stopped', e instanceof Error ? e.message : String(e));
    else if (!failures) bad('Stopped', e.message);
  })
  .finally(() => {
    console.log(failures ? `\n${failures} problem(s). The first one is where it stopped.` : process.argv.includes('--notices')
          ? '\nLive change notices reach a signed-in screen.'
          : '\nThe live site handled a delivery, a mid-ride re-route and a give-back end to end. To restore the demo drive exactly: npm run seed:cloud -- --reset');
    process.exit(failures ? 1 : 0);
  });
