/**
 * The keyword reader is what runs when Bedrock can't be reached, so every way a caretaker might say a number
 * or an item has to land on the right change. One case per phrasing.
 */
import { describe, expect, it } from 'vitest';
import { applyChange, cleanChanges, confirmationText, ITEM_HINDI, MAX_REQUEST, parseNeedKeywords, type ChangeMode, type NeedChange } from '../src/voice.js';
import { ITEMS, ITEM_LABEL, type Item } from '../src/types.js';

const one = (text: string) => {
  const out = parseNeedKeywords(text);
  expect(out, text).toHaveLength(1);
  return out[0]!;
};

describe('number words, Hindi', () => {
  const words: [string, number][] = [
    ['एक', 1], ['दो', 2], ['तीन', 3], ['चार', 4], ['पांच', 5], ['पाँच', 5], ['छह', 6], ['छः', 6], ['सात', 7], ['आठ', 8],
    ['नौ', 9], ['दस', 10], ['बारह', 12], ['पंद्रह', 15], ['बीस', 20], ['पच्चीस', 25], ['तीस', 30], ['पैंतीस', 35],
    ['चालीस', 40], ['पैंतालीस', 45], ['पचास', 50], ['साठ', 60], ['सत्तर', 70], ['अस्सी', 80], ['नब्बे', 90], ['सौ', 100],
  ];
  it.each(words)('"%s कंबल चाहिए" asks for %i blankets', (word, n) => {
    expect(one(`${word} कंबल चाहिए`)).toEqual({ item: 'BLANKET', mode: 'set', quantity: n });
  });
  it.each(words)('"%s और थर्मल" adds %i thermals', (word, n) => {
    expect(one(`${word} और थर्मल`)).toEqual({ item: 'THERMAL', mode: 'add', quantity: n });
  });
});

describe('number words, English and Hinglish', () => {
  const words: [string, number][] = [
    ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5], ['six', 6], ['seven', 7], ['eight', 8], ['nine', 9],
    ['ten', 10], ['twelve', 12], ['fifteen', 15], ['twenty', 20], ['twenty-five', 25], ['thirty', 30], ['forty', 40],
    ['fifty', 50], ['sixty', 60], ['seventy', 70], ['eighty', 80], ['ninety', 90], ['hundred', 100],
    ['das', 10], ['bees', 20], ['tees', 30], ['chalees', 40], ['pachas', 50], ['pachaas', 50], ['saath', 60], ['sau', 100],
  ];
  it.each(words)('"need %s blankets" asks for %i', (word, n) => {
    expect(one(`need ${word} blankets`)).toEqual({ item: 'BLANKET', mode: 'set', quantity: n });
  });
  it.each(words)('"%s more jackets" adds %i adult jackets', (word, n) => {
    expect(one(`${word} more jackets`)).toEqual({ item: 'JACKET_ADULT', mode: 'add', quantity: n });
  });
  it.each(words)('capitals don\'t matter: "%s"', (word, n) => {
    expect(one(`${word.toUpperCase()} THERMALS`).quantity).toBe(n);
  });
});

describe('digits', () => {
  const values = [0, 1, 2, 5, 7, 9, 10, 11, 18, 20, 25, 33, 40, 48, 50, 64, 75, 99, 100, 120, 150, 200, 250, 360, 499, 500];
  it.each(values)('reads %i written in digits', (n) => {
    expect(one(`${n} blankets`).quantity).toBe(n);
  });
  const deva: [string, number][] = [
    ['०', 0], ['१', 1], ['२', 2], ['३', 3], ['४', 4], ['५', 5], ['६', 6], ['७', 7], ['८', 8], ['९', 9],
    ['१०', 10], ['२०', 20], ['२५', 25], ['४०', 40], ['५५', 55], ['९९', 99], ['१००', 100], ['२५०', 250],
  ];
  it.each(deva)('reads Devanagari digits %s as %i', (d, n) => {
    expect(one(`${d} कंबल`).quantity).toBe(n);
  });
  it.each([600, 750, 999])('drops %i, past the most one shelter can ask for', (n) => {
    expect(parseNeedKeywords(`${n} blankets`)).toEqual([]);
  });
});

describe('item words', () => {
  const words: [string, Item][] = [
    ['कंबल', 'BLANKET'], ['कम्बल', 'BLANKET'], ['रज़ाई', 'BLANKET'], ['रजाई', 'BLANKET'], ['blanket', 'BLANKET'], ['blankets', 'BLANKET'],
    ['kambal', 'BLANKET'], ['razai', 'BLANKET'], ['rajai', 'BLANKET'],
    ['जैकेट', 'JACKET_ADULT'], ['jacket', 'JACKET_ADULT'], ['jackets', 'JACKET_ADULT'], ['स्वेटर', 'JACKET_ADULT'], ['sweater', 'JACKET_ADULT'], ['sweaters', 'JACKET_ADULT'],
    ['बच्चों की जैकेट', 'JACKET_CHILD'], ['बच्चों के स्वेटर', 'JACKET_CHILD'], ['child jacket', 'JACKET_CHILD'], ['children jackets', 'JACKET_CHILD'],
    ['kids jackets', 'JACKET_CHILD'], ['kid sweater', 'JACKET_CHILD'], ['bacche ki jacket', 'JACKET_CHILD'], ['bacchon ke sweater', 'JACKET_CHILD'],
    ['थर्मल', 'THERMAL'], ['thermal', 'THERMAL'], ['thermals', 'THERMAL'], ['inner', 'THERMAL'], ['inners', 'THERMAL'], ['इनर', 'THERMAL'],
  ];
  it.each(words)('"12 %s" is %s', (word, item) => {
    expect(one(`12 ${word}`)).toEqual({ item, mode: 'set', quantity: 12 });
  });
  it.each(words)('"%s 12 chahiye" is %s with the number after', (word, item) => {
    expect(one(`${word} 12 chahiye`).item).toBe(item);
  });
  it.each(words)('"12 aur %s" adds to %s', (word, item) => {
    expect(one(`12 aur ${word}`)).toEqual({ item, mode: 'add', quantity: 12 });
  });
});

describe('add, reduce or set', () => {
  const phrasings: [string, ChangeMode][] = [
    ['need 30 blankets', 'set'], ['30 blankets chahiye', 'set'], ['हमें 30 कंबल चाहिए', 'set'], ['total 30 blankets', 'set'],
    ['30 more blankets', 'add'], ['30 extra blankets', 'add'], ['30 और कंबल', 'add'], ['aur 30 kambal', 'add'], ['30 kambal zyada', 'add'],
    ['30 कंबल ज़्यादा', 'add'], ['30 कंबल ज्यादा', 'add'], ['30 अतिरिक्त कंबल', 'add'], ['30 कम्बल और', 'add'],
    ['30 blankets less', 'reduce'], ['30 fewer blankets', 'reduce'], ['reduce blankets by 30', 'reduce'], ['30 कंबल कम', 'reduce'],
    ['30 kambal kam karo', 'reduce'], ['30 कंबल घटा दो', 'reduce'], ['30 kambal nahi chahiye', 'reduce'], ['30 कंबल नहीं चाहिए', 'reduce'],
    ['30 blankets no longer needed', 'reduce'], ['कम 30 कम्बल', 'reduce'],
  ];
  it.each(phrasings)('"%s" means %s', (text, mode) => {
    expect(one(text)).toEqual({ item: 'BLANKET', mode, quantity: 30 });
  });
});

describe('two items in one note', () => {
  const notes: [string, NeedChange[]][] = [
    ['20 blankets and 10 thermals', [{ item: 'BLANKET', mode: 'set', quantity: 20 }, { item: 'THERMAL', mode: 'set', quantity: 10 }]],
    ['20 कंबल और 10 थर्मल', [{ item: 'BLANKET', mode: 'set', quantity: 20 }, { item: 'THERMAL', mode: 'set', quantity: 10 }]],
    ['20 kambal aur 10 jacket', [{ item: 'BLANKET', mode: 'set', quantity: 20 }, { item: 'JACKET_ADULT', mode: 'set', quantity: 10 }]],
    ['20 blankets. 5 more thermals', [{ item: 'BLANKET', mode: 'set', quantity: 20 }, { item: 'THERMAL', mode: 'add', quantity: 5 }]],
    ['बीस कंबल। दस थर्मल', [{ item: 'BLANKET', mode: 'set', quantity: 20 }, { item: 'THERMAL', mode: 'set', quantity: 10 }]],
    ['need 40 blankets; 8 kids jackets', [{ item: 'BLANKET', mode: 'set', quantity: 40 }, { item: 'JACKET_CHILD', mode: 'set', quantity: 8 }]],
    ['child jacket 10 and 20 blankets', [{ item: 'JACKET_CHILD', mode: 'set', quantity: 10 }, { item: 'BLANKET', mode: 'set', quantity: 20 }]],
    ['10 thermals less!\n15 more blankets', [{ item: 'THERMAL', mode: 'reduce', quantity: 10 }, { item: 'BLANKET', mode: 'add', quantity: 15 }]],
    ['30 blankets? 6 jackets', [{ item: 'BLANKET', mode: 'set', quantity: 30 }, { item: 'JACKET_ADULT', mode: 'set', quantity: 6 }]],
    ['5 inner and 5 sweaters', [{ item: 'THERMAL', mode: 'set', quantity: 5 }, { item: 'JACKET_ADULT', mode: 'set', quantity: 5 }]],
    ['20 blankets. 30 blankets', [{ item: 'BLANKET', mode: 'set', quantity: 30 }]],
    ['10 blankets. 10 more blankets. 3 blankets less', [{ item: 'BLANKET', mode: 'reduce', quantity: 3 }]],
    ['1 blanket. 2 jackets. 3 kids jackets. 4 thermals', [
      { item: 'BLANKET', mode: 'set', quantity: 1 }, { item: 'JACKET_ADULT', mode: 'set', quantity: 2 },
      { item: 'JACKET_CHILD', mode: 'set', quantity: 3 }, { item: 'THERMAL', mode: 'set', quantity: 4 },
    ]],
  ];
  it.each(notes)('"%s"', (text, expected) => {
    expect(parseNeedKeywords(text)).toEqual(expected);
  });
});

describe('notes with nothing to change', () => {
  const nothing = [
    '', '   ', 'hello', 'नमस्ते', 'blankets please', 'हमें कंबल चाहिए', 'kitne log hain', 'thank you', '20', 'बीस',
    'we need help', 'call me back', 'shelter is full tonight', 'twenty people here', '20 log hain', 'kal aana',
    'need food', '20 plates', '10 chairs', 'socks 10',
  ];
  it.each(nothing)('"%s" proposes nothing', (text) => {
    expect(parseNeedKeywords(text)).toEqual([]);
  });
});

describe('applyChange', () => {
  const rows: [number, ChangeMode, number, number][] = [
    [0, 'set', 0, 0], [0, 'set', 10, 10], [40, 'set', 10, 10], [40, 'set', 60, 60], [40, 'set', 40, 40], [10, 'set', 500, 500],
    [0, 'add', 10, 10], [40, 'add', 20, 60], [490, 'add', 20, 500], [500, 'add', 1, 500], [0, 'add', 0, 0], [7, 'add', 3, 10],
    [40, 'reduce', 10, 30], [40, 'reduce', 40, 0], [40, 'reduce', 60, 0], [0, 'reduce', 5, 0], [5, 'reduce', 0, 5], [100, 'reduce', 1, 99],
    [10, 'set', 600, 500], [10, 'set', -5, 0], [10, 'add', 2.4, 12], [10, 'add', 2.6, 13], [10, 'reduce', 2.5, 8], [10, 'set', 7.5, 8],
  ];
  it.each(rows)('%i then %s %d gives %i', (current, mode, quantity, expected) => {
    expect(applyChange(current, { item: 'BLANKET', mode, quantity })).toBe(expected);
  });
  it.each(ITEMS)('never goes outside 0 to %s for %s', (item) => {
    for (const mode of ['set', 'add', 'reduce'] as const) {
      for (const q of [0, 1, 250, 500, 5000]) {
        const n = applyChange(250, { item, mode, quantity: q });
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(MAX_REQUEST);
      }
    }
  });
});

describe('cleanChanges drops malformed proposals', () => {
  const bad: [string, unknown][] = [
    ['not a list', { item: 'BLANKET', mode: 'set', quantity: 1 }],
    ['null', null],
    ['a string', 'BLANKET 10'],
    ['unknown item', [{ item: 'SOCKS', mode: 'set', quantity: 1 }]],
    ['lower-case item', [{ item: 'blanket', mode: 'set', quantity: 1 }]],
    ['unknown mode', [{ item: 'BLANKET', mode: 'double', quantity: 1 }]],
    ['missing mode', [{ item: 'BLANKET', quantity: 1 }]],
    ['negative quantity', [{ item: 'BLANKET', mode: 'set', quantity: -1 }]],
    ['quantity past the cap', [{ item: 'BLANKET', mode: 'set', quantity: 501 }]],
    ['quantity not a number', [{ item: 'BLANKET', mode: 'set', quantity: 'lots' }]],
    ['infinite quantity', [{ item: 'BLANKET', mode: 'set', quantity: Infinity }]],
    ['NaN quantity', [{ item: 'BLANKET', mode: 'set', quantity: NaN }]],
    ['null entry', [null]],
    ['number entry', [7]],
  ];
  it.each(bad)('%s', (_name, raw) => {
    expect(cleanChanges(raw)).toEqual([]);
  });
  it.each(ITEMS)('keeps a well-formed %s change', (item) => {
    expect(cleanChanges([{ item, mode: 'add', quantity: 5 }])).toEqual([{ item, mode: 'add', quantity: 5 }]);
  });
  it.each([['3', 3], ['12.4', 12], ['12.6', 13], [0, 0], [500, 500]] as [unknown, number][])('reads quantity %s as %i', (q, n) => {
    expect(cleanChanges([{ item: 'THERMAL', mode: 'set', quantity: q }])[0]?.quantity).toBe(n);
  });
  it('keeps the last change for a repeated item', () => {
    expect(cleanChanges([{ item: 'BLANKET', mode: 'set', quantity: 5 }, { item: 'BLANKET', mode: 'add', quantity: 7 }])).toEqual([{ item: 'BLANKET', mode: 'add', quantity: 7 }]);
  });
  it('looks at no more than eight entries', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ item: ITEMS[i % 4], mode: 'set', quantity: i }));
    expect(cleanChanges(many).map((c) => c.quantity).sort((a, b) => a - b)).toEqual([4, 5, 6, 7]);
  });
});

describe('the confirmation the caretaker taps', () => {
  const cases: [Item, ChangeMode, number, number, number][] = ITEMS.flatMap((item) => [
    [item, 'set', 40, 60, 60], [item, 'add', 40, 20, 60], [item, 'reduce', 40, 15, 25], [item, 'reduce', 10, 30, 0],
  ] as [Item, ChangeMode, number, number, number][]);
  it.each(cases)('%s %s: %i with %i becomes %i', (item, mode, current, quantity, after) => {
    const text = confirmationText('Nizamuddin', [{ item, mode, quantity }], [{ item, requested: current }], 'note');
    expect(text).toContain(`${ITEM_HINDI[item]} (${ITEM_LABEL[item]}): ${current} → ${after}`);
    expect(text).toContain('Nizamuddin:');
    expect(text.endsWith('सही है? / Is this right?')).toBe(true);
  });
  it.each(ITEMS)('starts from 0 when the shelter has not asked for %s', (item) => {
    expect(confirmationText('X', [{ item, mode: 'add', quantity: 4 }], [], 't')).toContain(': 0 → 4');
  });
  it('quotes at most 300 characters of what it heard', () => {
    const text = confirmationText('X', [], [], 'a'.repeat(1000));
    expect(text).toContain(`“${'a'.repeat(300)}”`);
    expect(text).not.toContain('a'.repeat(301));
  });
});
