import { createHash, randomBytes, randomInt } from 'node:crypto';

/** A 4-digit one-time code the caretaker reads out at handover. */
export function newDeliveryCode(): { code: string; salt: string; hash: string } {
  const code = String(randomInt(0, 10_000)).padStart(4, '0');
  const salt = randomBytes(8).toString('hex');
  return { code, salt, hash: hashCode(code, salt) };
}

export function hashCode(code: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${code}`).digest('hex');
}

export function shortId(prefix: string): string {
  // Human-readable ids for labels: B-7KQ2 style, no ambiguous characters.
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  let s = '';
  for (let i = 0; i < 4; i++) s += alphabet[randomInt(0, alphabet.length)];
  return `${prefix}-${s}`;
}
