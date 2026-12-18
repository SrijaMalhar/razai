/**
 * End-to-end check of the Telegram + voice Lambdas against DynamoDB Local, with a local stand-in for
 * Telegram, Secrets Manager, Lambda invoke and Bedrock (which fails on purpose, to exercise the keyword fallback).
 *
 *   java -jar DynamoDBLocal.jar -inMemory -port 8000 &
 *   npx tsx scripts/voice-e2e.ts
 */
import http from 'node:http';
import { createTable, dropTable, Ledger, localClients } from '@razai/core';

const PORT = 8899;
const TABLE = `razai-voice-e2e-${Date.now()}`;
const SECRET = { botToken: '123456:TEST-token-for-local-e2e-only', webhookSecret: 'local-webhook-secret', botUsername: 'razai_test_bot' };

const sent: { method: string; body: Record<string, unknown> }[] = [];
const invoked: unknown[] = [];

const server = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    const url = req.url ?? '';
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (String(req.headers['x-amz-target'] ?? '').includes('GetSecretValue')) return reply(200, { SecretString: JSON.stringify(SECRET) });
    if (url.includes('/functions/') && url.endsWith('/invocations')) {
      invoked.push(JSON.parse(data));
      return reply(202, {});
    }
    const tg = url.match(/^\/bot[^/]+\/(\w+)$/);
    if (tg) {
      sent.push({ method: tg[1]!, body: JSON.parse(data || '{}') });
      return reply(200, { ok: true, result: { message_id: 1 } });
    }
    // Anything else (Bedrock) fails, so the voice function falls back to keywords.
    return reply(500, { message: 'stand-in: unavailable' });
  });
});

Object.assign(process.env, {
  AWS_REGION: 'ap-south-1',
  AWS_ACCESS_KEY_ID: 'local',
  AWS_SECRET_ACCESS_KEY: 'local',
  AWS_ENDPOINT_URL_DYNAMODB: 'http://127.0.0.1:8000',
  AWS_ENDPOINT_URL_SECRETS_MANAGER: `http://127.0.0.1:${PORT}`,
  AWS_ENDPOINT_URL_LAMBDA: `http://127.0.0.1:${PORT}`,
  AWS_ENDPOINT_URL_BEDROCK_RUNTIME: `http://127.0.0.1:${PORT}`,
  TELEGRAM_API_BASE: `http://127.0.0.1:${PORT}`,
  TELEGRAM_SECRET_ARN: 'arn:aws:secretsmanager:ap-south-1:000000000000:secret:test',
  VOICE_FUNCTION_NAME: 'razai-voice',
  BEDROCK_MODEL_ID: 'global.amazon.nova-2-lite-v1:0',
  RAZAI_TABLE: TABLE,
});

function check(ok: boolean, what: string) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) process.exitCode = 1;
}

async function main() {
  await new Promise<void>((r) => server.listen(PORT, r));
  const { client, doc } = localClients();
  await createTable(client, TABLE);
  const ledger = new Ledger({ doc, table: TABLE });
  await ledger.putShelter({ id: 'S-KG', name: 'Kashmere Gate shelter', lat: 28.667, lng: 77.228, capacity: 80, occupancy: 70, vulnerable: true, seeded: true } as never);
  await ledger.setNeed({ shelterId: 'S-KG', item: 'BLANKET', requested: 40, actor: 'seed' });
  await ledger.putProfile({ userId: 'care-kg', role: 'caretaker', name: 'Caretaker, Kashmere Gate', shelterId: 'S-KG' });

  const { handler: webhook } = await import('../amplify/functions/telegram/handler');
  const { handler: voice } = await import('../amplify/functions/voice/handler');
  const post = (update: unknown, secret = SECRET.webhookSecret) =>
    webhook({ headers: { 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify(update) });
  const chat = { id: 555, type: 'private' };

  check((await post({ message: { message_id: 1, chat, text: 'hi' } }, 'wrong')).statusCode === 401, 'rejects a request without the webhook secret');

  const { code } = await ledger.createLinkCode('care-kg');
  await post({ message: { message_id: 2, chat, text: `/start ${code}` } });
  check(String(sent.at(-1)?.body.text).startsWith('Linked to Kashmere Gate shelter'), 'links the chat with the one-time code');

  await post({ message: { message_id: 3, chat, text: 'बीस और कंबल चाहिए' } });
  check(invoked.length === 1, 'hands the message to the voice function');

  await voice(invoked[0] as never);
  const confirm = sent.at(-1)!;
  const buttons = (confirm.body.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]!;
  check(String(confirm.body.text).includes('कंबल (Blankets): 40 → 60'), 'proposes Blankets 40 → 60 and asks to confirm');
  check(String(confirm.body.text).includes('keyword matching'), 'says when the keyword fallback was used');
  check((await ledger.snapshot()).needs.find((n) => n.item === 'BLANKET')?.requested === 40, 'nothing changes before the tap');

  const ok = buttons[0]!.callback_data;
  await Promise.all([
    post({ callback_query: { id: 'q1', data: ok, message: { message_id: 9, chat } } }),
    post({ callback_query: { id: 'q2', data: ok, message: { message_id: 9, chat } } }),
  ]);
  const need = (await ledger.snapshot()).needs.find((n) => n.item === 'BLANKET');
  check(need?.requested === 60, `a double tap on Yes applies it once (now ${need?.requested})`);
  const events = await ledger.events(5);
  check(events.some((e) => e.type === 'NEED_SET' && e.detail === 'was 40, by voice note'), 'the coordinator feed records it as a voice note');

  // ---- volunteer alerts: the same bot tells a volunteer about a re-route and a hold about to end
  await ledger.putPoint({ id: 'P-GD', name: 'Gurudwara desk', lat: 28.657, lng: 77.231, seeded: true });
  await ledger.putShelter({ id: 'S-JM', name: 'Jama Masjid shelter', lat: 28.651, lng: 77.233, capacity: 60, occupancy: 40, seeded: true } as never);
  await ledger.setNeed({ shelterId: 'S-JM', item: 'BLANKET', requested: 30, actor: 'seed' });
  await ledger.putProfile({ userId: 'vol-ravi', role: 'volunteer', name: 'Ravi' });
  await ledger.ensureVolunteer('vol-ravi', 'Ravi');
  const volChat = { id: 777, type: 'private' };
  const link = await ledger.createLinkCode('vol-ravi');
  await post({ message: { message_id: 20, chat: volChat, text: `/start ${link.code}` } });
  check(String(sent.at(-1)?.body.text).startsWith('Linked. Razai will message you here'), 'links a volunteer chat for alerts');

  // A 5-minute hold, so the sweep sees it ending soon.
  const short = new Ledger({ doc, table: TABLE, holdMinutes: 5 });
  await short.logBundle({ id: 'B-E2E1', pointId: 'P-GD', item: 'BLANKET', qty: 10, actor: 'coordinator', seeded: true });
  await short.claim({ bundleId: 'B-E2E1', shelterId: 'S-KG', volunteerId: 'vol-ravi', requestId: 'e2e-claim' });
  const { handler: expire } = await import('../amplify/functions/expire/handler');
  const first = (await expire({})) as { warned: number };
  const toRavi = () => sent.filter((m) => m.body.chat_id === '777').map((m) => String(m.body.text));
  check(first.warned === 1 && toRavi().some((t) => t.startsWith('Your hold on B-E2E1 at Gurudwara desk ends at')), 'reminds the volunteer before the hold ends');
  check(((await expire({})) as { warned: number }).warned === 0, 'reminds only once per hold');

  const before = (await ledger.snapshot()).needs.find((n) => n.shelterId === 'S-KG' && n.item === 'BLANKET')!;
  const after = await ledger.setNeed({ shelterId: 'S-KG', item: 'BLANKET', requested: 0, actor: 'care-kg' });
  const { handler: stream } = await import('../amplify/functions/stream/handler');
  const { marshall } = await import('@aws-sdk/util-dynamodb');
  await stream({
    Records: [
      {
        eventName: 'MODIFY',
        dynamodb: {
          OldImage: marshall({ kind: 'need', ...before }, { removeUndefinedValues: true }) as never,
          NewImage: marshall({ kind: 'need', ...after }, { removeUndefinedValues: true }) as never,
        },
      },
    ],
  });
  check(
    toRavi().some((t) => t.startsWith('Kashmere Gate shelter no longer needs your 10 blankets. Jama Masjid shelter does')),
    'tells the volunteer about the re-route, and leaves the choice to the app',
  );

  await dropTable(client, TABLE);
  server.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
