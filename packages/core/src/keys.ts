import type { Item } from './types.js';

// Single-table layout. GSI1 groups everything in a drive so one query rebuilds the whole picture.
export const K = {
  shelter: (id: string) => ({ PK: `SHELTER#${id}`, SK: 'META' }),
  need: (shelterId: string, item: Item) => ({ PK: `SHELTER#${shelterId}`, SK: `NEED#${item}` }),
  incoming: (shelterId: string, bundleId: string) => ({ PK: `SHELTER#${shelterId}`, SK: `INCOMING#${bundleId}` }),
  point: (id: string) => ({ PK: `POINT#${id}`, SK: 'META' }),
  volunteer: (id: string) => ({ PK: `VOL#${id}`, SK: 'META' }),
  bundle: (id: string) => ({ PK: `BUNDLE#${id}`, SK: 'META' }),
  suggestion: (volunteerId: string, bundleId: string) => ({ PK: `VOL#${volunteerId}`, SK: `SUGGEST#${bundleId}` }),
  totals: (driveId: string) => ({ PK: `DRIVE#${driveId}`, SK: 'TOTALS' }),
  idem: (key: string) => ({ PK: `IDEM#${key}`, SK: 'IDEM' }),
  user: (userId: string) => ({ PK: `USER#${userId}`, SK: 'PROFILE' }),
  /** One-time code a caretaker sends to the Telegram bot to link their chat. */
  linkCode: (code: string) => ({ PK: `LINK#${code}`, SK: 'LINK' }),
  telegram: (chatId: string) => ({ PK: `TG#${chatId}`, SK: 'LINK' }),
  /** The other direction: which chat to alert for a user. */
  telegramUser: (userId: string) => ({ PK: `USER#${userId}`, SK: 'TELEGRAM' }),
  /** One donation: the bundles a donor handed in together, found by the code the donor keeps. */
  donation: (code: string) => ({ PK: `DONATION#${code}`, SK: 'META' }),
  /** A need change heard in a voice note, waiting for the caretaker's tap. */
  pendingVoice: (id: string) => ({ PK: `VOICE#${id}`, SK: 'PENDING' }),
  driveIndex: (driveId: string, sk: string) => ({ GSI1PK: `DRIVE#${driveId}`, GSI1SK: sk }),
  feedIndex: (driveId: string, sk: string) => ({ GSI1PK: `FEED#${driveId}`, GSI1SK: sk }),
};

export const GSI1 = 'GSI1';

const KEY_ATTRS = new Set(['PK', 'SK', 'GSI1PK', 'GSI1SK', 'kind', 'ttl']);

/** Drop storage-only attributes before handing an item to callers. */
export function strip<T>(item: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) if (!KEY_ATTRS.has(k)) out[k] = v;
  return out as T;
}
