import { describe, expect, it } from 'vitest';
import { receiptText } from '../src/receipt.js';
import type { Bundle } from '../src/types.js';

const b: Bundle = {
  id: 'B-7KQ2', driveId: 'd', pointId: 'P1', item: 'BLANKET', qty: 10, state: 'VERIFIED',
  verifiedAt: '2026-12-18T22:42:00+05:30', createdAt: '2026-12-18T18:00:00+05:30', version: 5, seeded: false,
};

describe('donor receipt', () => {
  it('says where and when, and the temperature when it is known', () => {
    const r = receiptText(b, 'Kashmere Gate shelter', 5);
    expect(r.subject).toBe('Your donation reached Kashmere Gate shelter');
    expect(r.body).toContain('10 blankets (bundle B-7KQ2) reached Kashmere Gate shelter');
    expect(r.body).toContain('10:42 pm IST');
    expect(r.body).toContain('It was 5°C there at the time (Open-Meteo).');
  });

  it('leaves the temperature out rather than guessing', () => {
    expect(receiptText(b, 'Kashmere Gate shelter').body).not.toMatch(/°C/);
  });
});
