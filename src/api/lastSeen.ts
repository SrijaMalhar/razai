/**
 * What a screen last loaded, kept on the phone so the app still shows something useful with no signal.
 * Only the signed-in person's own screens are kept, and signing out clears them.
 * Nothing here is ever sent back to the server: it is read-only, and the screen says how old it is.
 */
export interface Saved<T> {
  value: T;
  savedAt: string;
}

const PREFIX = 'razai.last.';
/** A screen bigger than this is not worth filling the phone's storage with. */
const MAX_CHARS = 200_000;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

function store(): Store | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function lastSeenKey(mode: string, userId: string, name: string): string {
  return `${PREFIX}${mode}.${userId}.${name}`;
}

export function saveLast<T>(key: string, value: T, now = new Date(), s: Store | undefined = store()): void {
  if (!s) return;
  try {
    const raw = JSON.stringify({ value, savedAt: now.toISOString() } satisfies Saved<T>);
    if (raw.length > MAX_CHARS) return;
    s.setItem(key, raw);
  } catch {
    // Storage full or blocked (private mode): the screen still works, it just won't open offline.
  }
}

export function loadLast<T>(key: string, s: Store | undefined = store()): Saved<T> | undefined {
  if (!s) return undefined;
  try {
    const raw = s.getItem(key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Saved<T>;
    return parsed && typeof parsed.savedAt === 'string' && 'value' in parsed ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Forget every saved screen on this phone, e.g. on sign out. Saved pickups and deliveries are kept. */
export function clearLast(s: Store | undefined = store()): void {
  if (!s) return;
  const keys: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const k = s.key(i);
    if (k?.startsWith(PREFIX)) keys.push(k);
  }
  for (const k of keys) s.removeItem(k);
}
