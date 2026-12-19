/**
 * Every sentence a volunteer or caretaker can see, in both languages. The priority reasons are generated
 * by the real scoring code, so a new reason shape that has no Hindi fails here before it reaches a phone.
 */
import { describe, expect, it } from 'vitest';
import { scoreNeed, type Forecast } from '@razai/core/priority';
import type { Item, LedgerEvent, Need, Shelter, Volunteer } from '@razai/core/types';
import { agoHi, ITEM_HI, messageHi, qtyHi, reasonHi } from './i18n';
import { ago, clock, ITEM_LABEL, ITEMS, minutesLeft, qtyLabel } from './format';
import { eventNamer } from './eventText';

const NOW = '2026-12-18T21:00:00.000Z';
const latinWords = (s: string) => s.replace(/°C/g, '').match(/[A-Za-z]+/g) ?? [];

describe('every priority reason the core writes has Hindi', () => {
  const shelter = (hasChildren: boolean, hasElderly: boolean, occupancy: number): Shelter => ({
    id: 'S', driveId: 'd', name: 'S', area: 'A', lat: 28.6, lng: 77.2, capacity: 80, occupancy, hasChildren, hasElderly, seeded: true,
  });
  const need = (item: Item, remaining: number, hoursOld: number): Need => ({
    shelterId: 'S', item, requested: remaining, pledged: 0, received: 0, remaining,
    confirmedAt: new Date(Date.parse(NOW) - hoursOld * 3_600_000).toISOString(), updatedAt: NOW, version: 1,
  });
  const forecasts: (Forecast | undefined)[] = [
    undefined,
    ...[0, 2, 4, 5, 7, 11, 13, 18, 21, 23].map((h) => ({ minTempC: 3.5, coldestHour: h, source: 'seeded' as const, fetchedAt: NOW })),
    { minTempC: -1, source: 'open-meteo', fetchedAt: NOW },
  ];
  const grid = ITEMS.flatMap((item) => forecasts.flatMap((f, fi) => [[item, fi, f, true, false, 78, 1, 2.4], [item, fi, f, false, true, 40, 4, 11], [item, fi, f, true, true, 75, 7, undefined]] as const));
  it.each(grid)('%s, forecast #%i', (item, _fi, forecast, kids, elderly, occupancy, hoursOld, km) => {
    const p = scoreNeed({ shelter: shelter(kids, elderly, occupancy), need: need(item, 12, hoursOld), now: NOW, forecast, distanceKm: km });
    for (const r of p.reasons) {
      const hi = reasonHi(r);
      expect(hi, r).not.toBe(r);
      expect(latinWords(hi), `${r} → ${hi}`).toEqual([]);
    }
  });
});

describe('reason shapes', () => {
  const rows: [string, string][] = [
    ['Needs 30 more blankets', '30 और कंबल चाहिए'],
    ['Needs 1 more thermals', '1 और थर्मल चाहिए'],
    ['Needs 12 more adult jackets', '12 और बड़ों की जैकेट चाहिए'],
    ["Needs 5 more children's jackets", '5 और बच्चों की जैकेट चाहिए'],
    ['Needs 5 more socks', '5 और socks चाहिए'],
    ['Drops to 5°C by 12 AM', 'रात 12 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 1 AM', 'रात 1 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 3 AM', 'रात 3 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 4 AM', 'सुबह 4 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 9 AM', 'सुबह 9 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 12 PM', 'दोपहर 12 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 3 PM', 'दोपहर 3 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 5 PM', 'शाम 5 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 6 PM', 'शाम 6 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 7 PM', 'रात 7 बजे तक 5°C तक ठंड'],
    ['Drops to 5°C by 11 PM', 'रात 11 बजे तक 5°C तक ठंड'],
    ['Drops to -2.5°C by 5 AM', 'सुबह 5 बजे तक -2.5°C तक ठंड'],
    ['Drops to 0°C tonight', 'आज रात 0°C तक ठंड'],
    ['Drops to 7.3°C tonight', 'आज रात 7.3°C तक ठंड'],
    ['Forecast unavailable, cold not counted', 'मौसम का अनुमान नहीं मिला, ठंड नहीं गिनी गई'],
    ['Has children', 'यहाँ बच्चे हैं'],
    ['Has elderly residents', 'यहाँ बुज़ुर्ग हैं'],
    ['Has children and elderly residents', 'यहाँ बच्चे और बुज़ुर्ग हैं'],
    ['Nearly full: 72 of 80', 'लगभग भरा: 80 में से 72'],
    ['Nearly full: 100 of 100', 'लगभग भरा: 100 में से 100'],
    ['0 km ride', '0 किमी का सफ़र'],
    ['12.5 km ride', '12.5 किमी का सफ़र'],
    ['Need confirmed 3 h ago, so counted at 88%', 'ज़रूरत 3 घंटे पहले पक्की हुई थी, इसलिए 88% गिनी गई'],
    ['Need confirmed 12 h ago, so counted at 50%', 'ज़रूरत 12 घंटे पहले पक्की हुई थी, इसलिए 50% गिनी गई'],
    ['Something new', 'Something new'],
  ];
  it.each(rows)('"%s"', (en, hi) => {
    expect(reasonHi(en)).toBe(hi);
  });
});

describe('server messages a volunteer or caretaker can see', () => {
  const fixed = [
    'Can’t reach the server. Check your connection.', 'Your sign-in expired. Sign in again.', 'Lots of claims at once. Tap again.',
    'The need kept changing while saving. Try again.', 'You already have a run. Finish or release it first.',
    'You are set to not riding. Switch on "I can ride now" to take a run.', 'Finish or give back your run before going off for the night.',
    'That shelter no longer needs a bundle this size. Pick another run.', 'That shelter filled up in the meantime. Ask the coordinator for a new destination.',
    'Too many wrong codes. Ask the caretaker to confirm receipt in their portal.', 'This bundle is reserved for someone else',
    'This run belongs to another volunteer', 'This bundle is not waiting for pickup', 'This bundle has not been picked up yet',
    'Scan the bundle at pickup before delivering it', 'Only a bundle in transit can be handed over', 'Already verified',
    'This run has already changed', 'This suggestion was already answered', 'The code is 4 digits', 'This bundle is not coming to your shelter',
    'Your account is not linked to a shelter yet', 'That shelter has not asked for this item',
  ];
  it.each(fixed)('"%s" has a Hindi version with no English left in it', (msg) => {
    const hi = messageHi(msg);
    expect(hi).not.toBe(msg);
    expect(latinWords(hi.replace(/"[^"]*"/g, ''))).toEqual([]);
  });
  const shaped: [string, string][] = [
    ['Ravi reserved this a moment ago. Pick your next best run below.', 'Ravi ने अभी-अभी यह ले लिया। नीचे अगला सबसे अच्छा रन चुनें।'],
    ['Another volunteer reserved this a moment ago. Pick your next best run below.', 'Another volunteer ने अभी-अभी यह ले लिया। नीचे अगला सबसे अच्छा रन चुनें।'],
    ["That code doesn't match. 4 tries left.", 'कोड मेल नहीं खाया। 4 कोशिश बाकी।'],
    ["That code doesn't match. 1 try left.", 'कोड मेल नहीं खाया। 1 कोशिश बाकी।'],
    ["That code doesn't match. 0 tries left.", 'कोड मेल नहीं खाया। 0 कोशिश बाकी।'],
    ['This label is B-7KQ2, but your run is B-M9XA', 'यह लेबल B-7KQ2 है, पर आपका रन B-M9XA है'],
    ['Nizamuddin needs these again. Keep going to your original shelter.', 'Nizamuddin को फिर से इनकी ज़रूरत है। अपने पहले वाले शेल्टर ही जाएँ।'],
    ['Nizamuddin no longer needs these. AIIMS gate: Needs 10 more blankets.', 'Nizamuddin को अब इनकी ज़रूरत नहीं। AIIMS gate: 10 और कंबल चाहिए।'],
    ['A no longer needs these. B: Drops to 3°C by 5 AM, 2.1 km ride.', 'A को अब इनकी ज़रूरत नहीं। B: सुबह 5 बजे तक 3°C तक ठंड, 2.1 किमी का सफ़र।'],
    ['Something the server added later', 'Something the server added later'],
  ];
  it.each(shaped)('"%s"', (en, hi) => {
    expect(messageHi(en)).toBe(hi);
  });
});

describe('quantities', () => {
  const rows: [Item, number, string, string][] = ITEMS.flatMap((item) => [0, 1, 2, 10].map((n) => [item, n, '', ''] as [Item, number, string, string]));
  it.each(rows)('%s × %i reads right in English and Hindi', (item, n) => {
    const en = qtyLabel(item, n);
    expect(en.startsWith(`${n} `)).toBe(true);
    if (n === 1) expect(en).not.toMatch(/s$/);
    else expect(en).toBe(`${n} ${ITEM_LABEL[item].toLowerCase()}`);
    expect(qtyHi(item, n)).toBe(`${n} ${ITEM_HI[item]}`);
  });
});

describe('how long ago', () => {
  const now = Date.parse(NOW);
  const rows: [number, string, string][] = [
    [0, 'just now', 'अभी'], [10, 'just now', 'अभी'], [44, 'just now', 'अभी'], [45, '1 min ago', '1 मिनट पहले'], [89, '1 min ago', '1 मिनट पहले'],
    [90, '2 min ago', '2 मिनट पहले'], [600, '10 min ago', '10 मिनट पहले'], [3540, '59 min ago', '59 मिनट पहले'], [3600, '1 h ago', '1 घंटे पहले'],
    [3660, '1 h 1 min ago', '1 घंटे 1 मिनट पहले'], [5400, '1 h 30 min ago', '1 घंटे 30 मिनट पहले'], [7200, '2 h ago', '2 घंटे पहले'],
    [36000, '10 h ago', '10 घंटे पहले'], [-60, 'just now', 'अभी'],
  ];
  it.each(rows)('%i s ago reads "%s" / "%s"', (s, en, hi) => {
    const iso = new Date(now - s * 1000).toISOString();
    expect(ago(iso, now)).toBe(en);
    expect(agoHi(iso, now)).toBe(hi);
  });
  it('is empty with no time', () => {
    expect(ago(undefined)).toBe('');
    expect(agoHi(undefined)).toBe('');
  });
});

describe('minutes left on a hold', () => {
  const now = Date.parse(NOW);
  const rows: [number, number][] = [[-120, 0], [0, 0], [1, 1], [59, 1], [60, 1], [61, 2], [600, 10], [1200, 20], [1199, 20]];
  it.each(rows)('%i s left shows %i min', (s, m) => {
    expect(minutesLeft(new Date(now + s * 1000).toISOString(), now)).toBe(m);
  });
  it('is 0 with no hold', () => {
    expect(minutesLeft(undefined, now)).toBe(0);
  });
});

describe('clock times are India time', () => {
  const rows: [string, RegExp][] = [
    ['2026-12-18T15:30:00.000Z', /^9:00\s?pm$/i], ['2026-12-18T18:30:00.000Z', /^12:00\s?am$/i], ['2026-12-18T23:45:00.000Z', /^5:15\s?am$/i],
    ['2026-12-19T06:30:00.000Z', /^12:00\s?pm$/i], ['2026-12-19T00:01:00.000Z', /^5:31\s?am$/i],
  ];
  it.each(rows)('%s shows as %s', (iso, re) => {
    expect(clock(iso)).toMatch(re);
  });
});

describe('the live feed in plain English', () => {
  const shelters = [{ id: 'S-SKK', name: 'Sarai Kale Khan' }] as Shelter[];
  const volunteers = [{ id: 'V1', name: 'Ravi' }] as Volunteer[];
  const name = eventNamer(shelters, volunteers);
  const e = (over: Partial<LedgerEvent>): LedgerEvent => ({ id: 'e', driveId: 'd', at: NOW, actor: 'V1', type: 'CLAIMED', bundleId: 'B-1', shelterId: 'S-SKK', item: 'BLANKET', qty: 10, ...over });
  const rows: [string, Partial<LedgerEvent>, string][] = [
    ['logged', { type: 'BUNDLE_LOGGED', actor: 'demo-coord-1' }, 'B-1 logged: 10 blankets'],
    ['claimed', { type: 'CLAIMED' }, 'Ravi claimed B-1 for Sarai Kale Khan'],
    ['expired', { type: 'HOLD_EXPIRED', actor: 'system' }, 'Hold on B-1 ran out; back in the pool'],
    ['released', { type: 'RELEASED' }, 'Ravi released B-1'],
    ['released by the coordinator', { type: 'RELEASED', actor: 'demo-coord-1' }, 'Coordinator released B-1'],
    ['picked up', { type: 'PICKED_UP' }, 'Ravi picked up B-1'],
    ['handed over', { type: 'HANDED_OVER' }, 'Ravi handed over B-1 at Sarai Kale Khan'],
    ['verified', { type: 'VERIFIED' }, '10 blankets verified at Sarai Kale Khan'],
    ['verified, one thermal', { type: 'VERIFIED', item: 'THERMAL', qty: 1 }, '1 thermal verified at Sarai Kale Khan'],
    ['need set', { type: 'NEED_SET', actor: 'demo-care-1', qty: 40, detail: 'was 30' }, 'Sarai Kale Khan now asks for 40 blankets (was 30)'],
    ['need set for jackets', { type: 'NEED_SET', actor: 'demo-care-1', item: 'JACKET_CHILD', qty: 6, detail: 'by voice note' }, "Sarai Kale Khan now asks for 6 children's jackets (by voice note)"],
    ['need reconfirmed', { type: 'NEED_RECONFIRMED', actor: 'demo-care-1' }, 'Sarai Kale Khan confirmed its need'],
    ['redirect suggested', { type: 'REDIRECT_SUGGESTED', actor: 'system' }, 'Suggested sending B-1 to Sarai Kale Khan instead'],
    ['redirect accepted', { type: 'REDIRECT_ACCEPTED' }, 'Ravi re-routed B-1 to Sarai Kale Khan'],
    ['redirect declined', { type: 'REDIRECT_DECLINED' }, 'Ravi kept their original route for B-1'],
    ['unknown volunteer', { type: 'PICKED_UP', actor: 'V9' }, 'V9 picked up B-1'],
    ['unknown shelter', { type: 'CLAIMED', shelterId: 'S-X' }, 'Ravi claimed B-1 for S-X'],
  ];
  it.each(rows)('%s', (_name, over, text) => {
    expect(name(e(over))).toBe(text);
  });
});
