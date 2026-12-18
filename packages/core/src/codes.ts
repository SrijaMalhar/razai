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

const DONATION_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/**
 * The code a donor keeps to follow their donation: D-7KQ2-M9XA. Eight characters from 31 is about 850 billion
 * codes, so nobody finds someone else's donation by trying codes one after another.
 */
export function newDonationCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += DONATION_ALPHABET[randomInt(0, DONATION_ALPHABET.length)];
  return `D-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** A typed code counts with or without dashes, spaces or capitals: "d 7kq2 m9xa" is D-7KQ2-M9XA. */
export function normalizeDonationCode(typed: string): string | undefined {
  const s = typed.toUpperCase().replace(/[^0-9A-Z]/g, '');
  const body = s.startsWith('D') && s.length === 9 ? s.slice(1) : s.length === 8 ? s : undefined;
  return body ? `D-${body.slice(0, 4)}-${body.slice(4)}` : undefined;
}
