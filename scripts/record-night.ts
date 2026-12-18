/**
 * Records one demo night through the real Razai API and saves it for the public "Watch tonight's drive" replay.
 *
 *   npm run dev:api -- --seeded-weather     (DynamoDB Local on :8000 first)
 *   npm run record:night
 *
 * Nothing here is drawn by hand: every frame is the coordinator's dashboard exactly as the API returned it after
 * a real call (claims through the DynamoDB transaction, the re-route from the stream handler, codes checked by
 * the ledger). Only the clock on each frame is ours: the recording takes a minute, the story spans an evening.
 * Shelters, people and needs are the seeded demo data and are labelled as such in the replay.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const API = process.env.RAZAI_API ?? 'http://localhost:8787';
const OUT = new URL('../public/demo/night.json', import.meta.url);

const COORD = 'demo-coordinator';
const V = { ravi: 'demo-vol-1', aisha: 'demo-vol-2', kabir: 'demo-vol-3', meera: 'demo-vol-4', arjun: 'demo-vol-5', sana: 'demo-vol-6' };
const care = (shelterId: string) => `demo-care-${shelterId}`;

type Json = Record<string, any>;

async function call<T = any>(user: string, op: string, input: Json = {}): Promise<T> {
  const res = await fetch(`${API}/api/${op}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-razai-user': user },
    body: JSON.stringify(input),
  });
  const body = (await res.json()) as { ok: boolean; result?: T; error?: { code: string; message: string } };
  if (!body.ok) throw Object.assign(new Error(body.error?.message ?? op), { code: body.error?.code });
  return body.result as T;
}
const rid = () => randomUUID();
const ITEM: Record<string, string> = { BLANKET: 'blankets', JACKET_ADULT: 'adult jackets', JACKET_CHILD: "children's jackets", THERMAL: 'thermals' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Phone {
  who: string;
  kind: 'runs' | 'taken' | 'redirect' | 'delivered' | 'caretaker';
  title: string;
  lines: string[];
  score?: number;
  button?: string;
}
interface Frame {
  clock: string;
  title: string;
  caption: string;
  focus?: string;
  phone?: Phone;
  dash: Json;
}

const frames: Frame[] = [];
async function snap(clock: string, title: string, caption: string, extra: Partial<Frame> = {}) {
  const d = await call(COORD, 'dashboard');
  // Keep what the replay draws; drop what it doesn't, so the file stays small.
  const dash = {
    snapshot: { ...d.snapshot, totals: d.snapshot.totals },
    balance: d.balance,
    priorities: d.priorities,
    escalations: d.escalations,
    forecasts: d.forecasts,
    distances: d.distances,
    events: d.events.slice(0, 8),
    now: d.now,
  };
  frames.push({ clock, title, caption, ...extra, dash });
  console.log(`${clock}  ${title}`);
}

const best = async (user: string) => (await call(user, 'myRuns')).options as Json[];
const shelterName = (d: Json, id: string) => (d.snapshot.shelters as Json[]).find((s) => s.id === id)?.name.replace(/ shelter$/, '') ?? id;

async function deliver(user: string, bundleId: string, shelterId: string) {
  const inc = await call(care(shelterId), 'incoming');
  const code = (inc.incoming as Json[]).find((i) => i.bundleId === bundleId)?.code;
  if (!code) throw new Error(`no code for ${bundleId}`);
  await call(user, 'verify', { bundleId, code, requestId: rid() });
  return code as string;
}

async function main() {
  const reset = await fetch(`${API}/local/reset`, { method: 'POST' });
  if (!reset.ok) throw new Error('Could not reset the local API. Is `npm run dev:api -- --seeded-weather` running?');
  await sleep(1500);

  const d0 = await call(COORD, 'dashboard');
  await snap(
    '6:30 PM',
    'The drive opens',
    `Three collection desks have ${d0.balance.totals.donated} items in ${d0.snapshot.bundles.length} labelled bundles. Five night shelters have said what they need. The red glow is how much each one is still missing.`,
  );

  // Ravi's best run, with the reasons.
  const raviRuns = await best(V.ravi);
  const top = raviRuns[0]!;
  const top2 = raviRuns.find((o) => o.bundleId !== top.bundleId && o.shelterId !== top.shelterId) ?? raviRuns[1]!;
  await snap('7:04 PM', 'Ravi opens Razai', `No scrolling through a group chat. Razai shows Ravi the run that matters most from where he is, and says why.`, {
    focus: top.shelterId,
    phone: {
      who: 'Ravi',
      kind: 'runs',
      title: `${top.qty} ${ITEM[top.item]} to ${shelterName(d0, top.shelterId)}`,
      lines: (top.priority.reasons as string[]).slice(0, 3),
      score: top.priority.score,
      button: 'Claim this run',
    },
  });

  // Ravi and Aisha tap the same bundle at the same moment.
  const race = await Promise.allSettled([
    call(V.ravi, 'claim', { bundleId: top.bundleId, shelterId: top.shelterId, requestId: rid() }),
    call(V.aisha, 'claim', { bundleId: top.bundleId, shelterId: top.shelterId, requestId: rid() }),
  ]);
  const raviWon = race[0].status === 'fulfilled';
  const winner = raviWon ? 'Ravi' : 'Aisha', loser = raviWon ? 'Aisha' : 'Ravi';
  const winnerId = raviWon ? V.ravi : V.aisha, loserId = raviWon ? V.aisha : V.ravi;
  const lost = race[raviWon ? 1 : 0];
  const lostMsg = lost.status === 'rejected' ? (lost.reason as Error).message : 'Taken';
  await snap(
    '7:05 PM',
    'Two people tap the same bundle',
    `${winner} and ${loser} claim the same ${top.qty} ${ITEM[top.item]} in the same second. In a group chat both would ride off. Here one DynamoDB transaction lets exactly one of them have it.`,
    { focus: top.shelterId, phone: { who: loser, kind: 'taken', title: lostMsg, lines: ['Your next best run is just below.'] } },
  );

  // The loser takes their next best run straight away.
  const loserRuns = await best(loserId);
  const next = loserRuns.find((o) => o.shelterId !== top.shelterId) ?? loserRuns[0]!;
  await call(loserId, 'claim', { bundleId: next.bundleId, shelterId: next.shelterId, requestId: rid() });
  await snap('7:06 PM', `${loser} takes the next run`, `${loser} is on ${next.qty} ${ITEM[next.item]} for ${shelterName(d0, next.shelterId)} instead. Each claim is held for 20 minutes, then goes back to the pool if nobody picks it up.`, {
    focus: next.shelterId,
  });

  // Kabir and Meera claim too.
  const kRuns = await best(V.kabir);
  const k = kRuns.find((o) => o.shelterId !== top.shelterId) ?? kRuns[0]!;
  await call(V.kabir, 'claim', { bundleId: k.bundleId, shelterId: k.shelterId, requestId: rid() });
  const mRuns = await best(V.meera);
  const m = mRuns.find((o) => o.shelterId !== k.shelterId && o.shelterId !== top.shelterId) ?? mRuns.find((o) => o.shelterId !== top.shelterId) ?? mRuns[0]!;
  await call(V.meera, 'claim', { bundleId: m.bundleId, shelterId: m.shelterId, requestId: rid() });

  // Pickups: scanning the label must match the claimed bundle.
  for (const [u, b] of [[winnerId, top.bundleId], [loserId, next.bundleId], [V.kabir, k.bundleId]] as const) {
    await call(u, 'pickup', { bundleId: b, scannedId: b, requestId: rid() });
  }
  await snap('7:20 PM', 'Riders scan and set off', `Each rider scans the QR label on their bundle at the desk. A wrong bundle is refused. The stitched threads are runs on the road now, and every caretaker sees who is coming and roughly when.`);

  // Kashmere Gate doesn't need blankets any more.
  const kg = top.shelterId;
  const kgNeed = (await call(COORD, 'dashboard')).snapshot.needs.find((n: Json) => n.shelterId === kg && n.item === top.item);
  await call(care(kg), 'setNeed', { item: top.item, requested: kgNeed.received, requestId: rid() });
  // The stream handler notices the over-pledge and suggests a better place for the blankets already on the road.
  let sug: Json | undefined;
  for (let i = 0; i < 20 && !sug; i++) {
    await sleep(600);
    sug = (await call(winnerId, 'myRuns')).redirects?.[0];
  }
  const dNow = await call(COORD, 'dashboard');
  await snap(
    '7:31 PM',
    `${shelterName(dNow, kg)} is suddenly full`,
    `A government truck dropped blankets at ${shelterName(dNow, kg)}. The caretaker taps it in. ${winner} is already riding there with ${top.qty} more.`,
    { focus: kg },
  );
  if (sug) {
    await snap(
      '7:31 PM',
      'Razai suggests a better place',
      `Seconds later ${winner} gets a suggestion: take the same blankets on to ${shelterName(dNow, sug.toShelterId)}, ${sug.extraKm} km more. It's a suggestion, never an order. The coordinator sees it too.`,
      {
        focus: sug.toShelterId,
        phone: { who: winner, kind: 'redirect', title: `Take them to ${shelterName(dNow, sug.toShelterId)} instead?`, lines: [sug.reason], button: 'Go there instead' },
      },
    );
    await call(winnerId, 'acceptRedirect', { bundleId: sug.bundleId, requestId: rid() });
    await snap('7:32 PM', `${winner} says yes`, `The thread re-stitches to ${shelterName(dNow, sug.toShelterId)}. Kashmere Gate's count drops, ${shelterName(dNow, sug.toShelterId)}'s rises, and the totals still add up.`, {
      focus: sug.toShelterId,
    });
  }

  // Deliveries: the caretaker reads a 4-digit code to the rider. Nothing counts as delivered before that.
  const code = await deliver(loserId, next.bundleId, next.shelterId);
  await snap('7:48 PM', `${loser} hands over at ${shelterName(dNow, next.shelterId)}`, `The caretaker reads out a one-time code, ${code}. ${loser} types it in and only then does the ring fill solid green. A "delivered" message in a group chat proves nothing. This does.`, {
    focus: next.shelterId,
    phone: { who: loser, kind: 'delivered', title: 'Delivered and confirmed', lines: [`Code ${code} matched`, `${shelterName(dNow, next.shelterId)} got ${next.qty} ${ITEM[next.item]}`] },
  });
  const wb = top.bundleId;
  const wShelter = sug ? sug.toShelterId : kg;
  await deliver(winnerId, wb, wShelter);
  await deliver(V.kabir, k.bundleId, k.shelterId);
  await snap('8:05 PM', 'Two more confirmed', `${wShelter === k.shelterId ? `${winner} and Kabir both reach ${shelterName(dNow, wShelter)}` : `${winner} reaches ${shelterName(dNow, wShelter)} and Kabir reaches ${shelterName(dNow, k.shelterId)}`}. Donors who left an email get a receipt with the time and the temperature there.`, { focus: wShelter });

  // A need nobody has confirmed lately counts for less until someone checks.
  const stale = (await call(COORD, 'dashboard')).escalations.find((e: Json) => e.kind === 'NEEDS_RECONFIRMATION');
  if (stale) {
    await snap('8:20 PM', `${shelterName(dNow, stale.shelterId)} has gone quiet`, `${shelterName(dNow, stale.shelterId)} asked hours ago and hasn't confirmed since. Razai frosts it over and counts it for less, so riders aren't sent to a need that may be gone.`, {
      focus: stale.shelterId,
    });
    await call(COORD, 'reconfirmNeed', { shelterId: stale.shelterId, item: stale.item });
    await snap('8:24 PM', 'One phone call clears the frost', `The coordinator calls, the caretaker says yes, one tap. The need is fresh again and moves back up the list.`, { focus: stale.shelterId });
  }

  // The rest of the evening: everyone keeps taking the best run left until the desks or the needs run out.
  const riders = [V.ravi, V.aisha, V.kabir, V.meera, V.arjun, V.sana];
  await call(V.meera, 'pickup', { bundleId: m.bundleId, scannedId: m.bundleId, requestId: rid() });
  await deliver(V.meera, m.bundleId, m.shelterId);
  let rounds = 0;
  for (; rounds < 6; rounds++) {
    let any = false;
    for (const u of riders) {
      const o = (await best(u))[0];
      if (!o) continue;
      try {
        await call(u, 'claim', { bundleId: o.bundleId, shelterId: o.shelterId, requestId: rid() });
        await call(u, 'pickup', { bundleId: o.bundleId, scannedId: o.bundleId, requestId: rid() });
        await deliver(u, o.bundleId, o.shelterId);
        any = true;
      } catch {
        // Someone else got there first, or the need filled: exactly what should happen.
      }
    }
    if (rounds === 1) await snap('9:30 PM', 'The evening rush', 'Six volunteers keep taking the best run left. No one is told the same bundle is theirs; no shelter gets more than it asked for.');
    if (!any) break;
  }
  const end = await call(COORD, 'dashboard');
  const t = end.balance.totals;
  const met = (end.snapshot.needs as Json[]).filter((n) => n.remaining <= 0).length;
  await snap(
    '11:40 PM',
    'The night closes',
    `${t.verified} items delivered and confirmed by the shelters themselves, ${t.available} still at the desks for tomorrow, and ${met} of ${end.snapshot.needs.length} needs fully met. Every item is accounted for.`,
  );

  mkdirSync(new URL('.', OUT), { recursive: true });
  writeFileSync(
    OUT,
    JSON.stringify({
      recordedAt: new Date().toISOString(),
      note: 'Recorded through the Razai API on seeded demo data. The clock on each frame is the story time, not the recording time.',
      frames,
    }),
  );
  console.log(`\n${frames.length} frames -> public/demo/night.json`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
