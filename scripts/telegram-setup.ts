/**
 * Connect your Telegram bot to the deployed backend. Run on your own machine, after deploying:
 *
 *   npm run telegram:setup
 *
 * 1. Create a bot with @BotFather in Telegram and copy its token.
 * 2. Paste the token when this script asks. It is stored in AWS Secrets Manager only: not in the repo,
 *    not in a file, not in chat.
 * The script then points the bot's webhook at the razai-telegram function URL.
 */
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';

const outputs = JSON.parse(readFileSync('amplify_outputs.json', 'utf8')) as {
  custom?: { telegramSecretArn?: string; telegramWebhookUrl?: string; region?: string };
};
const arn = outputs.custom?.telegramSecretArn;
const url = outputs.custom?.telegramWebhookUrl;
if (!arn || !url) throw new Error('amplify_outputs.json has no Telegram settings. Deploy the latest backend first.');
const sm = new SecretsManagerClient({ region: outputs.custom?.region ?? 'ap-south-1' });

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput.bind(rl);
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => write(s.startsWith(question) ? s : '');
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function telegram<T>(token: string, method: string, body: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const out = (await res.json()) as { ok: boolean; result: T; description?: string };
  if (!out.ok) throw new Error(`Telegram ${method}: ${out.description}`);
  return out.result;
}

async function main() {
  const current = JSON.parse((await sm.send(new GetSecretValueCommand({ SecretId: arn }))).SecretString ?? '{}') as {
    botToken?: string;
    webhookSecret: string;
  };
  const typed = process.env.TELEGRAM_BOT_TOKEN || (await askHidden('Paste the bot token from @BotFather (input hidden): '));
  // Pick the token out of whatever was pasted: Terminal's paste markers, a stray space, or BotFather's whole message.
  const token = typed.match(/\d{5,}:[\w-]{30,}/)?.[0] ?? '';
  if (!token) {
    throw new Error(
      typed
        ? `That does not look like a bot token (got ${typed.length} characters, expected 123456789:AAH...). In BotFather, tap the token once to copy it.`
        : 'Nothing was pasted. Copy the token in Telegram first (tap it once in BotFather\'s message), then run this again.',
    );
  }

  const me = await telegram<{ username: string }>(token, 'getMe');
  await sm.send(new PutSecretValueCommand({ SecretId: arn, SecretString: JSON.stringify({ ...current, botToken: token, botUsername: me.username }) }));
  await telegram(token, 'setWebhook', {
    url,
    secret_token: current.webhookSecret,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  });
  await telegram(token, 'setMyCommands', { commands: [{ command: 'start', description: 'Link this chat to your shelter' }] });
  console.log(`Done. @${me.username} now sends updates to Razai.`);
  console.log('Caretakers: open your shelter page and tap "Connect Telegram".');
  console.log('The Lambdas cache the token for up to 5 minutes, so give it a moment before the first voice note.');
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
