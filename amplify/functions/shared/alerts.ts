/**
 * Telegram alerts to volunteers who linked a chat. Best effort: if the bot isn't set up, the volunteer
 * didn't link a chat, or Telegram is down, nothing else is affected. The app stays the source of truth.
 */
import type { Ledger } from '@razai/core';
import { botConfigured, botSecret, say } from './telegram';

export async function alertUser(L: Ledger, userId: string | undefined, text: string): Promise<boolean> {
  if (!userId) return false;
  try {
    if (!botConfigured(await botSecret())) return false;
    const chatId = await L.chatFor(userId);
    if (!chatId) return false;
    await say(chatId, text);
    return true;
  } catch (e) {
    console.warn('[alerts] not sent', (e as Error).name);
    return false;
  }
}
