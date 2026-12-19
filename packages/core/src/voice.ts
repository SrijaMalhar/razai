/**
 * Turning a caretaker's message ("बीस और कंबल चाहिए", "need 20 more blankets") into a proposed need change.
 * The model (or the keyword fallback) only proposes; the caretaker confirms with one tap before anything changes.
 */
import { ITEMS, ITEM_LABEL, type Item, type Need } from './types.js';

export type ChangeMode = 'set' | 'add' | 'reduce';

export interface NeedChange {
  item: Item;
  mode: ChangeMode;
  quantity: number;
}

export interface ProposedUpdate {
  changes: NeedChange[];
  /** How the message was understood: 'model' (Bedrock via Strands) or 'keywords' (fallback, no model). */
  source: 'model' | 'keywords';
  transcript: string;
}

export const ITEM_HINDI: Record<Item, string> = {
  BLANKET: 'कंबल',
  JACKET_ADULT: 'बड़ों की जैकेट',
  JACKET_CHILD: 'बच्चों की जैकेट',
  THERMAL: 'थर्मल',
};

export const MAX_REQUEST = 500;

export function applyChange(current: number, c: NeedChange): number {
  const next = c.mode === 'set' ? c.quantity : c.mode === 'add' ? current + c.quantity : current - c.quantity;
  return Math.max(0, Math.min(MAX_REQUEST, Math.round(next)));
}

/** Drop anything malformed, merge repeats of the same item (last one wins). */
export function cleanChanges(raw: unknown): NeedChange[] {
  if (!Array.isArray(raw)) return [];
  const byItem = new Map<Item, NeedChange>();
  for (const r of raw.slice(0, 8)) {
    const c = r as Partial<NeedChange>;
    if (!c || !ITEMS.includes(c.item as Item)) continue;
    if (c.mode !== 'set' && c.mode !== 'add' && c.mode !== 'reduce') continue;
    const q = Number(c.quantity);
    if (!Number.isFinite(q) || q < 0 || q > MAX_REQUEST) continue;
    byItem.set(c.item as Item, { item: c.item as Item, mode: c.mode, quantity: Math.round(q) });
  }
  return [...byItem.values()];
}

/** The confirmation the caretaker sees, in Hindi and English: "कंबल (Blankets): 40 → 60". */
export function confirmationText(shelterName: string, changes: NeedChange[], needs: Pick<Need, 'item' | 'requested'>[], transcript: string): string {
  const current = (item: Item) => needs.find((n) => n.item === item)?.requested ?? 0;
  const lines = changes.map((c) => `• ${ITEM_HINDI[c.item]} (${ITEM_LABEL[c.item]}): ${current(c.item)} → ${applyChange(current(c.item), c)}`);
  return [`सुना / Heard: “${transcript.slice(0, 300)}”`, '', `${shelterName}:`, ...lines, '', 'सही है? / Is this right?'].join('\n');
}

// ------------------------------------------------------------------ keyword fallback (no model)

const ITEM_WORDS: [Item, RegExp][] = [
  ['JACKET_CHILD', /(बच्च\S*|child\S*|kids?|bacch\S*)\s*(की|ke|ki|के)?\s*(जैकेट|jacket\S*|sweater\S*|स्वेटर)/i],
  ['JACKET_ADULT', /(जैकेट|jacket\S*|स्वेटर|sweater\S*)/i],
  ['THERMAL', /(थर्मल|thermal\S*|inner\S*|इनर)/i],
  ['BLANKET', /(कंबल|कम्बल|रज़ाई|रजाई|blanket\S*|kambal|razai|rajai)/i],
];

const NUMBER_WORDS: Record<string, number> = {
  एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, छः: 6, सात: 7, आठ: 8, नौ: 9, दस: 10,
  बारह: 12, पंद्रह: 15, बीस: 20, पच्चीस: 25, तीस: 30, पैंतीस: 35, चालीस: 40, पैंतालीस: 45, पचास: 50,
  साठ: 60, सत्तर: 70, अस्सी: 80, नब्बे: 90, सौ: 100,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12,
  fifteen: 15, twenty: 20, 'twenty-five': 25, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  das: 10, bees: 20, tees: 30, chalees: 40, pachas: 50, pachaas: 50, saath: 60, sau: 100,
};

const ADD = /(और|aur|more|extra|अतिरिक्त|zyada|ज़्यादा|ज्यादा)/i;
// "कम" only as a word of its own: "कम्बल" (blanket) starts with the same letters.
const REDUCE = /((?<![\u0900-\u097F])कम(?![\u0900-\u097F])|kam\b|less|fewer|reduce|घटा|nahi chahiye|नहीं चाहिए|no longer)/i;

function numberIn(text: string): number | undefined {
  const digits = text.match(/\d{1,3}/);
  if (digits) return Number(digits[0]);
  for (const word of text.split(/[\s,.।!?]+/)) {
    const n = NUMBER_WORDS[word.toLowerCase()];
    if (n !== undefined) return n;
  }
  return undefined;
}

/**
 * Good enough for short, single-item notes. Splits on sentence breaks and "and"/"और" between items,
 * so "20 more blankets and 10 thermals" gives two changes.
 */
export function parseNeedKeywords(text: string): NeedChange[] {
  const pieces = text
    .replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)))
    .split(/([.।!?\n;]+|\s(?:and|aur|और|तथा)\s(?=\S*\s*\d|\S+\s+(?:कंबल|blanket|jacket|जैकेट|thermal|थर्मल)))/i);
  const parts: string[] = [];
  const hasItem = (p: string) => ITEM_WORDS.some(([, re]) => re.test(p));
  for (let i = 0; i < pieces.length; i += 2) {
    const part = (pieces[i] ?? '').trim();
    const joiner = pieces[i - 1] ?? '';
    const last = parts[parts.length - 1];
    // "12 aur child jacket": a bare number, then "and/more", then the item. That "aur" meant "more", not a new item.
    if (last !== undefined && /\S/.test(joiner) && !/[.।!?\n;]/.test(joiner) && numberIn(last) !== undefined && !hasItem(last) && hasItem(part) && numberIn(part) === undefined) {
      parts[parts.length - 1] = `${last}${joiner}${part}`;
    } else if (part) parts.push(part);
  }
  const out: NeedChange[] = [];
  for (const part of parts) {
    const hit = ITEM_WORDS.find(([, re]) => re.test(part));
    const qty = numberIn(part);
    if (!hit || qty === undefined) continue;
    const mode: ChangeMode = REDUCE.test(part) ? 'reduce' : ADD.test(part) ? 'add' : 'set';
    out.push({ item: hit[0], mode, quantity: qty });
  }
  return cleanChanges(out);
}
