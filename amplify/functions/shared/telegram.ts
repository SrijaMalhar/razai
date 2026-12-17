/**
 * Minimal Telegram Bot API client.
 * The bot token lives in AWS Secrets Manager (created empty by the stack, filled by scripts/telegram-setup.ts),
 * never in the repo or in environment variables.
 */
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { env, fastFail } from './runtime';

export interface BotSecret {
  botToken: string;
  webhookSecret: string;
  botUsername?: string;
}

export interface InlineButton {
  text: string;
  callback_data: string;
}

const sm = new SecretsManagerClient({ region: process.env.AWS_REGION ?? 'ap-south-1', ...fastFail });
let cached: { value: BotSecret; at: number } | undefined;
/** Overridable only so the end-to-end test can point at a local stand-in. */
const API = process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org';

export async function botSecret(): Promise<BotSecret> {
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value;
  const out = await sm.send(new GetSecretValueCommand({ SecretId: env('TELEGRAM_SECRET_ARN') }));
  const value = JSON.parse(out.SecretString ?? '{}') as BotSecret;
  cached = { value, at: Date.now() };
  return value;
}

export function botConfigured(s: BotSecret): boolean {
  return /^\d+:[\w-]{20,}$/.test(s.botToken ?? '');
}

export async function tg<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
  const { botToken } = await botSecret();
  const res = await fetch(`${API}/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8_000),
  });
  const out = (await res.json()) as { ok: boolean; result?: T; description?: string };
  if (!out.ok) throw new Error(`Telegram ${method} failed: ${out.description ?? res.status}`);
  return out.result as T;
}

export function say(chatId: string, text: string, buttons?: InlineButton[][]) {
  return tg('sendMessage', { chat_id: chatId, text, ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}) });
}

/** Download a voice note Telegram is holding for us. */
export async function downloadFile(fileId: string): Promise<Uint8Array> {
  const file = await tg<{ file_path: string; file_size?: number }>('getFile', { file_id: fileId });
  if ((file.file_size ?? 0) > 5_000_000) throw new Error('Voice note too long');
  const { botToken } = await botSecret();
  const res = await fetch(`${API}/file/bot${botToken}/${file.file_path}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Download failed: ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}
