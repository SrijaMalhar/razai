import { describe, expect, it } from 'vitest';
import { firstTranscript, heardToProposal, recognitionLang } from './speech';

const needs = [
  { item: 'BLANKET' as const, requested: 40 },
  { item: 'THERMAL' as const, requested: 10 },
];

describe('heardToProposal', () => {
  it('reads "twenty more blankets" as 40 → 60', () => {
    const { changes } = heardToProposal('we need twenty more blankets', needs);
    expect(changes).toEqual([{ item: 'BLANKET', mode: 'add', quantity: 20, from: 40, to: 60 }]);
  });

  it('reads Hindi "बीस और कंबल चाहिए" as 40 → 60', () => {
    const { changes } = heardToProposal('बीस और कंबल चाहिए', needs);
    expect(changes).toEqual([{ item: 'BLANKET', mode: 'add', quantity: 20, from: 40, to: 60 }]);
  });

  it('reads a total: "set blankets to fifty" is 40 → 50', () => {
    const { changes } = heardToProposal('set blankets to fifty', needs);
    expect(changes).toEqual([{ item: 'BLANKET', mode: 'set', quantity: 50, from: 40, to: 50 }]);
  });

  it('drops a change that would not move the total', () => {
    // Already 40; "need forty blankets in total" lands on the same number.
    expect(heardToProposal('we need forty blankets in total', needs).changes).toEqual([]);
  });

  it('never proposes below zero', () => {
    const { changes } = heardToProposal('fifty fewer thermals', needs);
    expect(changes).toEqual([{ item: 'THERMAL', mode: 'reduce', quantity: 50, from: 10, to: 0 }]);
  });

  it('starts a need from zero for an item not asked for yet', () => {
    const { changes } = heardToProposal('thirty child jackets', needs);
    expect(changes).toEqual([{ item: 'JACKET_CHILD', mode: 'set', quantity: 30, from: 0, to: 30 }]);
  });

  it('keeps the transcript for the caretaker to read back', () => {
    expect(heardToProposal('बीस और कंबल', needs).transcript).toBe('बीस और कंबल');
  });

  it('says nothing when it hears no item and number', () => {
    expect(heardToProposal('thank you so much', needs).changes).toEqual([]);
  });
});

describe('recognitionLang', () => {
  it('asks the engine for Hindi or Indian English', () => {
    expect(recognitionLang('hi')).toBe('hi-IN');
    expect(recognitionLang('en')).toBe('en-IN');
  });
});

describe('firstTranscript', () => {
  it('joins what the engine heard across results', () => {
    const e = { results: [[{ transcript: 'twenty more' }], [{ transcript: 'blankets' }]] };
    expect(firstTranscript(e)).toBe('twenty more blankets');
  });

  it('is empty when nothing was heard', () => {
    expect(firstTranscript({ results: [] })).toBe('');
  });
});
