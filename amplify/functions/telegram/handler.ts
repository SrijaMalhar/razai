/**
 * Telegram webhook (Lambda function URL).
 *  /start <code>      links this chat to a caretaker account (code shown on the caretaker page)
 *  voice note / text  hands off to razai-voice, which transcribes and proposes a need change
 *  Yes / No buttons   applies or drops the proposed change. Nothing changes without that tap.
 */
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { ITEM_HINDI, ITEM_LABEL, RazaiService, applyChange, toClientError, type Caller, type Need } from '@razai/core';
import { env, fastFail, forecasts, ledger, publish } from '../shared/runtime';
import { botSecret, say, tg } from '../shared/telegram';

interface UrlEvent {
  headers?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
}

interface Update {
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    text?: string;
    voice?: { file_id: string; duration: number };
    audio?: { file_id: string; duration?: number };
  };
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } };
}

export interface VoiceJob {
  chatId: string;
  userId: string;
  shelterId: string;
  fileId?: string;
  text?: string;
}

const L = ledger();
const service = new RazaiService({ ledger: L, forecasts, publish });
const lambda = new LambdaClient({ region: process.env.AWS_REGION ?? 'ap-south-1', ...fastFail });

const HOW_TO =
  'बोलकर बताइए क्या चाहिए, जैसे: “बीस और कंबल चाहिए”\nSay what you need, for example: “we need 20 more blankets”.\nYou will see the change and confirm it before anything updates.';

const VOLUNTEER_LINKED =
  'Linked. Razai will message you here if a shelter on your route no longer needs what you carry, and 5 minutes before a hold ends. You decide everything in the app.\nजुड़ गया। रास्ता बदलने का सुझाव और होल्ड खत्म होने से 5 मिनट पहले की याद यहाँ आएगी। फ़ैसला आप ऐप में करेंगे।';

export const handler = async (event: UrlEvent) => {
  const { webhookSecret } = await botSecret();
  if (!webhookSecret || event.headers?.['x-telegram-bot-api-secret-token'] !== webhookSecret) {
    return { statusCode: 401, body: 'unauthorized' };
  }
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '{}');
  try {
    await route(JSON.parse(raw) as Update);
  } catch (e) {
    console.error('[telegram]', e);
  }
  // Always 200, so Telegram does not retry the same update.
  return { statusCode: 200, body: 'ok' };
};

async function route(u: Update) {
  if (u.callback_query) return onButton(u.callback_query);
  const m = u.message;
  if (!m) return;
  const chatId = String(m.chat.id);
  if (m.chat.type !== 'private') return say(chatId, 'Please message me directly, not in a group.');

  const start = m.text?.match(/^\/start(?:\s+([A-Za-z0-9]{6}))?/);
  if (start) {
    if (!start[1]) return say(chatId, 'Open Razai, go to your shelter page and tap “Connect Telegram” to get your code.');
    const profile = await L.redeemLinkCode(start[1], chatId);
    if (!profile) return say(chatId, 'That code has expired or was already used. Get a new one from your shelter page.');
    if (profile.role === 'volunteer') return say(chatId, VOLUNTEER_LINKED);
    const shelter = profile.shelterId ? await L.shelterName(profile.shelterId) : undefined;
    return say(chatId, `Linked to ${shelter ?? 'your account'}.\n\n${HOW_TO}`);
  }

  const caller = await L.profileForChat(chatId);
  if (!caller) return say(chatId, 'This chat is not linked yet. Open your shelter page in Razai and tap “Connect Telegram”.');
  if (caller.role === 'volunteer') return say(chatId, VOLUNTEER_LINKED);
  if (caller.role !== 'caretaker' || !caller.shelterId) return say(chatId, 'Only shelter caretakers can update needs here.');

  const fileId = m.voice?.file_id ?? m.audio?.file_id;
  const text = m.text?.trim();
  if (!fileId && !text) return say(chatId, HOW_TO);
  if ((m.voice?.duration ?? 0) > 60) return say(chatId, 'Please keep voice notes under a minute.');

  await say(chatId, fileId ? 'सुन रहे हैं… / Listening…' : 'पढ़ रहे हैं… / Reading…');
  const job: VoiceJob = { chatId, userId: caller.userId, shelterId: caller.shelterId, fileId, text: fileId ? undefined : text?.slice(0, 500) };
  await lambda.send(new InvokeCommand({ FunctionName: env('VOICE_FUNCTION_NAME'), InvocationType: 'Event', Payload: JSON.stringify(job) }));
}

async function onButton(q: NonNullable<Update['callback_query']>) {
  const chatId = String(q.message?.chat.id ?? '');
  const [action, id] = (q.data ?? '').split(':');
  const pending = id && chatId ? await L.takePendingVoice(id, chatId) : undefined;
  if (!pending) {
    return tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Already handled or expired.' });
  }
  const edit = (text: string) => tg('editMessageText', { chat_id: chatId, message_id: q.message?.message_id, text });

  if (action !== 'ok') {
    await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Cancelled' });
    return edit(`रद्द / Cancelled. Nothing changed.\n“${pending.transcript.slice(0, 200)}”`);
  }

  const profile = await L.getProfile(pending.userId);
  if (!profile || profile.role !== 'caretaker' || profile.shelterId !== pending.shelterId) {
    return tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Your account no longer manages this shelter.' });
  }
  const caller: Caller = { userId: profile.userId, role: 'caretaker', name: profile.name, shelterId: profile.shelterId };

  // Apply each change to the need as it is now, not as it was when the note was heard.
  const snap = await L.snapshot();
  const lines: string[] = [];
  for (const c of pending.changes) {
    const before = snap.needs.find((n: Need) => n.shelterId === pending.shelterId && n.item === c.item)?.requested ?? 0;
    const after = applyChange(before, c);
    try {
      await service.call('setNeed', { shelterId: pending.shelterId, item: c.item, requested: after, via: 'voice', requestId: `voice-${pending.id}-${c.item}` }, caller);
      lines.push(`✓ ${ITEM_HINDI[c.item]} (${ITEM_LABEL[c.item]}): ${before} → ${after}`);
    } catch (e) {
      lines.push(`✗ ${ITEM_LABEL[c.item]}: ${toClientError(e).message}`);
    }
  }
  await tg('answerCallbackQuery', { callback_query_id: q.id, text: 'Updated' });
  return edit(`अपडेट हो गया / Updated:\n${lines.join('\n')}\n\nThe coordinator sees this now.`);
}
