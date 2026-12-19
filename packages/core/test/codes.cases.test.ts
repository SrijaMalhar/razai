/** Codes people read off paper or type on a phone: donation codes, bundle labels and the 4-digit handover code. */
import { describe, expect, it } from 'vitest';
import { hashCode, newDeliveryCode, newDonationCode, normalizeDonationCode, shortId } from '../src/codes.js';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

describe('a typed donation code', () => {
  const same: string[] = [
    'D-7KQ2-M9XA', 'd-7kq2-m9xa', 'D7KQ2M9XA', 'd7kq2m9xa', 'D 7KQ2 M9XA', 'd 7kq2 m9xa', '  D-7KQ2-M9XA  ', '7KQ2-M9XA', '7kq2m9xa',
    '7KQ2 M9XA', 'D–7KQ2–M9XA', 'D_7KQ2_M9XA', 'D.7KQ2.M9XA', 'D/7KQ2/M9XA', '(D-7KQ2-M9XA)', 'D-7K Q2-M9 XA', 'D--7KQ2--M9XA', 'd-7KQ2-m9XA',
  ];
  it.each(same)('"%s" is D-7KQ2-M9XA', (typed) => {
    expect(normalizeDonationCode(typed)).toBe('D-7KQ2-M9XA');
  });
  const wrong: string[] = ['', 'D', 'D-', 'D-7KQ2', '7KQ2', '7KQ2M9X', 'D-7KQ2-M', 'D-7KQ2-M9XAB', '7KQ2M9XAB1', 'X-7KQ2-M9XA1', 'hello', '12345', 'D-DEMO-20261', '-------'];
  it.each(wrong)('"%s" is not a donation code', (typed) => {
    expect(normalizeDonationCode(typed)).toBeUndefined();
  });
  it.each(['D-DEMO-2026', 'd demo 2026', 'DEMO2026'])('the seeded demo code "%s" reads as D-DEMO-2026', (typed) => {
    expect(normalizeDonationCode(typed)).toBe('D-DEMO-2026');
  });
  it.each(['DABC-DEFG', 'DDDDDDDD'])('an 8-character code starting with D keeps its D: "%s"', (typed) => {
    expect(normalizeDonationCode(typed)).toBe(`D-${typed.replace('-', '').slice(0, 4)}-${typed.replace('-', '').slice(4)}`);
  });
});

describe('new donation codes', () => {
  const codes = Array.from({ length: 40 }, () => newDonationCode());
  it.each(codes)('%s has the D-XXXX-XXXX shape, no look-alike characters, and survives being retyped', (code) => {
    expect(code).toMatch(/^D-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    for (const ch of code.slice(2).replace('-', '')) expect(ALPHABET).toContain(ch);
    expect(code).not.toMatch(/[01ILO]/);
    expect(normalizeDonationCode(code.toLowerCase().replace(/-/g, ' '))).toBe(code);
  });
  it('does not repeat across many draws', () => {
    const many = new Set(Array.from({ length: 5000 }, () => newDonationCode()));
    expect(many.size).toBe(5000);
  });
});

describe('bundle labels', () => {
  const prefixes = ['B', 'P', 'S', 'V', 'RACE'];
  it.each(prefixes)('a %s label is the prefix, a dash and four unambiguous characters', (prefix) => {
    for (let i = 0; i < 25; i++) {
      const id = shortId(prefix);
      expect(id.startsWith(`${prefix}-`)).toBe(true);
      expect(id.slice(prefix.length + 1)).toMatch(/^[2-9A-HJKMNP-Z]{4}$/);
    }
  });
});

describe('handover codes', () => {
  const draws = Array.from({ length: 30 }, () => newDeliveryCode());
  it.each(draws.map((d) => [d.code, d] as const))('code %s is 4 digits, salted, and only its own hash matches', (_code, d) => {
    expect(d.code).toMatch(/^\d{4}$/);
    expect(d.salt).toMatch(/^[0-9a-f]{16}$/);
    expect(d.hash).toBe(hashCode(d.code, d.salt));
    expect(d.hash).not.toBe(hashCode(String((Number(d.code) + 1) % 10_000).padStart(4, '0'), d.salt));
    expect(d.hash).not.toBe(hashCode(d.code, 'x' + d.salt.slice(1)));
    expect(d.hash).not.toContain(d.code === '0000' ? 'never' : d.code.repeat(4));
  });
  const pairs: [string, string][] = [['0000', 'aa'], ['1234', 'aa'], ['1234', 'bb'], ['9999', 'aa'], ['0042', 'cc']];
  it.each(pairs)('hash of %s with salt %s is a stable 64-character hex string', (code, salt) => {
    expect(hashCode(code, salt)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashCode(code, salt)).toBe(hashCode(code, salt));
  });
  it('gives different hashes for the same code under different salts', () => {
    expect(hashCode('1234', 'aa')).not.toBe(hashCode('1234', 'bb'));
  });
});
