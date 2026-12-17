import { describe, expect, it } from 'vitest';
import { applyChange, cleanChanges, confirmationText, parseNeedKeywords } from '../src/voice';

describe('keyword fallback', () => {
  it('reads Hindi number words and "more"', () => {
    expect(parseNeedKeywords('बीस और कंबल चाहिए')).toEqual([{ item: 'BLANKET', mode: 'add', quantity: 20 }]);
  });
  it('reads digits, English and children’s jackets', () => {
    expect(parseNeedKeywords('we need 15 kids jackets')).toEqual([{ item: 'JACKET_CHILD', mode: 'set', quantity: 15 }]);
  });
  it('reads a reduction', () => {
    expect(parseNeedKeywords('10 कंबल कम कर दो')).toEqual([{ item: 'BLANKET', mode: 'reduce', quantity: 10 }]);
  });
  it('splits two items', () => {
    expect(parseNeedKeywords('20 more blankets and 10 thermals')).toEqual([
      { item: 'BLANKET', mode: 'add', quantity: 20 },
      { item: 'THERMAL', mode: 'set', quantity: 10 },
    ]);
  });
  it('reads Devanagari digits', () => {
    expect(parseNeedKeywords('२५ थर्मल चाहिए')).toEqual([{ item: 'THERMAL', mode: 'set', quantity: 25 }]);
  });
  it('ignores messages that are not about needs', () => {
    expect(parseNeedKeywords('नमस्ते, आज ठंड बहुत है')).toEqual([]);
  });
});

describe('applying a change', () => {
  it('adds, sets and reduces without going below zero', () => {
    expect(applyChange(40, { item: 'BLANKET', mode: 'add', quantity: 20 })).toBe(60);
    expect(applyChange(40, { item: 'BLANKET', mode: 'set', quantity: 25 })).toBe(25);
    expect(applyChange(5, { item: 'BLANKET', mode: 'reduce', quantity: 10 })).toBe(0);
  });
  it('drops malformed model output', () => {
    expect(cleanChanges([{ item: 'SOCKS', mode: 'add', quantity: 3 }, { item: 'BLANKET', mode: 'add', quantity: -2 }, { item: 'THERMAL', mode: 'set', quantity: 12 }])).toEqual([
      { item: 'THERMAL', mode: 'set', quantity: 12 },
    ]);
  });
  it('shows before and after in Hindi and English', () => {
    const text = confirmationText('Kashmere Gate shelter', [{ item: 'BLANKET', mode: 'add', quantity: 20 }], [{ item: 'BLANKET', requested: 40 }], 'बीस और कंबल चाहिए');
    expect(text).toContain('कंबल (Blankets): 40 → 60');
  });
});
