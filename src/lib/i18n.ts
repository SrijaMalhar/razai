/**
 * English and Hindi for the two phone screens (volunteer and caretaker). The coordinator screen stays
 * in English. Each string is written as a pair where it is used, so the two never drift apart.
 */
import { createContext, useContext } from 'react';
import type { Item } from '@razai/core/types';
import { ITEM_LABEL, ITEM_ONE } from './format';

export type Lang = 'en' | 'hi';
const KEY = 'razai.lang';

export function storedLang(): Lang {
  try {
    return localStorage.getItem(KEY) === 'hi' ? 'hi' : 'en';
  } catch {
    return 'en';
  }
}

export function saveLang(lang: Lang) {
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* private mode: the choice lasts for this visit */
  }
}

export const LangContext = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: 'en', setLang: () => {} });

export const ITEM_HI: Record<Item, string> = {
  BLANKET: 'कंबल',
  JACKET_ADULT: 'बड़ों की जैकेट',
  JACKET_CHILD: 'बच्चों की जैकेट',
  THERMAL: 'थर्मल',
};

const ITEM_BY_PLURAL: Record<string, Item> = Object.fromEntries(
  (Object.keys(ITEM_LABEL) as Item[]).map((i) => [ITEM_LABEL[i].toLowerCase(), i]),
);

function hourHi(label: string): string {
  const m = /^(\d+) (AM|PM)$/.exec(label);
  if (!m) return label;
  const h = Number(m[1]);
  const part = m[2] === 'AM' ? (h === 12 || h < 4 ? 'रात' : 'सुबह') : h === 12 || h < 4 ? 'दोपहर' : h < 7 ? 'शाम' : 'रात';
  return `${part} ${h} बजे`;
}

/** Priority reasons arrive from the core in English; these are their fixed shapes. */
export function reasonHi(r: string): string {
  let m: RegExpExecArray | null;
  if ((m = /^Needs (\d+) more (.+)$/.exec(r))) {
    const item = ITEM_BY_PLURAL[m[2]!];
    return `${m[1]} और ${item ? ITEM_HI[item] : m[2]} चाहिए`;
  }
  if ((m = /^Drops to (-?[\d.]+)°C by (.+)$/.exec(r))) return `${hourHi(m[2]!)} तक ${m[1]}°C तक ठंड`;
  if ((m = /^Drops to (-?[\d.]+)°C tonight$/.exec(r))) return `आज रात ${m[1]}°C तक ठंड`;
  if (r === 'Forecast unavailable, cold not counted') return 'मौसम का अनुमान नहीं मिला, ठंड नहीं गिनी गई';
  if (r === 'Has children and elderly residents') return 'यहाँ बच्चे और बुज़ुर्ग हैं';
  if (r === 'Has children') return 'यहाँ बच्चे हैं';
  if (r === 'Has elderly residents') return 'यहाँ बुज़ुर्ग हैं';
  if ((m = /^Nearly full: (\d+) of (\d+)$/.exec(r))) return `लगभग भरा: ${m[2]} में से ${m[1]}`;
  if ((m = /^([\d.]+) km ride$/.exec(r))) return `${m[1]} किमी का सफ़र`;
  if ((m = /^Need confirmed (\d+) h ago, so counted at (\d+)%$/.exec(r)))
    return `ज़रूरत ${m[1]} घंटे पहले पक्की हुई थी, इसलिए ${m[2]}% गिनी गई`;
  return r;
}

/** Server messages a volunteer or caretaker can see, in Hindi. Anything else stays as the server wrote it. */
export function messageHi(msg: string): string {
  let m: RegExpExecArray | null;
  if ((m = /^(.+) reserved this a moment ago\. Pick your next best run below\.$/.exec(msg)))
    return `${m[1]} ने अभी-अभी यह ले लिया। नीचे अगला सबसे अच्छा रन चुनें।`;
  if ((m = /^That code doesn't match\. (\d+) tr(?:y|ies) left\.$/.exec(msg))) return `कोड मेल नहीं खाया। ${m[1]} कोशिश बाकी।`;
  if ((m = /^This label is (.+), but your run is (.+)$/.exec(msg))) return `यह लेबल ${m[1]} है, पर आपका रन ${m[2]} है`;
  if ((m = /^(.+) no longer needs these\. (.+?): (.+)\.$/.exec(msg)))
    return `${m[1]} को अब इनकी ज़रूरत नहीं। ${m[2]}: ${m[3]!.split(', ').map(reasonHi).join(', ')}।`;
  if ((m = /^(.+) needs these again\. Keep going to your original shelter\.$/.exec(msg)))
    return `${m[1]} को फिर से इनकी ज़रूरत है। अपने पहले वाले शेल्टर ही जाएँ।`;
  const fixed: Record<string, string> = {
    'Can’t reach the server. Check your connection.': 'सर्वर तक नहीं पहुँच पा रहे। अपना इंटरनेट देखें।',
    'Your sign-in expired. Sign in again.': 'आपका साइन-इन ख़त्म हो गया। फिर से साइन इन करें।',
    'Lots of claims at once. Tap again.': 'एक साथ बहुत लोग ले रहे हैं। फिर से दबाएँ।',
    'The need kept changing while saving. Try again.': 'सेव करते समय ज़रूरत बदलती रही। फिर से कोशिश करें।',
    'You already have a run. Finish or release it first.': 'आपके पास पहले से एक रन है। पहले उसे पूरा करें या छोड़ें।',
    'You are set to not riding. Switch on "I can ride now" to take a run.': 'आप अभी "नहीं चला रहे" पर हैं। रन लेने के लिए "मैं अभी चला सकता/सकती हूँ" दबाएँ।',
    'Finish or give back your run before going off for the night.': 'रात के लिए बंद करने से पहले अपना रन पूरा करें या लौटा दें।',
    'That shelter no longer needs a bundle this size. Pick another run.': 'उस शेल्टर को अब इतना बड़ा बंडल नहीं चाहिए। कोई और रन चुनें।',
    'That shelter filled up in the meantime. Ask the coordinator for a new destination.':
      'इस बीच वह शेल्टर भर गया। नई जगह के लिए कोऑर्डिनेटर से पूछें।',
    'Too many wrong codes. Ask the caretaker to confirm receipt in their portal.':
      'बहुत बार ग़लत कोड। केयरटेकर से अपने पोर्टल में मिलना पक्का करने को कहें।',
    'This bundle is reserved for someone else': 'यह बंडल किसी और के लिए रखा है',
    'This run belongs to another volunteer': 'यह रन किसी और वॉलंटियर का है',
    'This bundle is not waiting for pickup': 'यह बंडल उठाने के लिए नहीं रखा है',
    'This bundle has not been picked up yet': 'यह बंडल अभी उठाया नहीं गया',
    'Scan the bundle at pickup before delivering it': 'पहुँचाने से पहले उठाते समय बंडल स्कैन करें',
    'Only a bundle in transit can be handed over': 'सिर्फ़ रास्ते में चल रहा बंडल ही सौंपा जा सकता है',
    'Already verified': 'पहले ही पक्का हो चुका है',
    'This run has already changed': 'यह रन पहले ही बदल चुका है',
    'This suggestion was already answered': 'इस सुझाव का जवाब पहले ही दिया जा चुका है',
    'The code is 4 digits': 'कोड 4 अंकों का है',
    'This bundle is not coming to your shelter': 'यह बंडल आपके शेल्टर नहीं आ रहा',
    'Your account is not linked to a shelter yet': 'आपका अकाउंट अभी किसी शेल्टर से नहीं जुड़ा है',
    'That shelter has not asked for this item': 'उस शेल्टर ने यह चीज़ नहीं माँगी है',
  };
  return fixed[msg] ?? msg;
}

export function qtyHi(item: Item, qty: number): string {
  return `${qty} ${ITEM_HI[item]}`;
}

export function agoHi(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'अभी';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} मिनट पहले`;
  const h = Math.floor(m / 60);
  return `${h} घंटे ${m % 60 ? `${m % 60} मिनट ` : ''}पहले`;
}

/** The current language plus helpers: t('English', 'हिंदी') picks one. */
export function useLang() {
  const { lang, setLang } = useContext(LangContext);
  const hi = lang === 'hi';
  return {
    lang,
    setLang,
    t: (en: string, hiText: string) => (hi ? hiText : en),
    item: (i: Item) => (hi ? ITEM_HI[i] : ITEM_LABEL[i]),
    qty: (i: Item, n: number) => (hi ? qtyHi(i, n) : `${n} ${n === 1 ? ITEM_ONE[i] : ITEM_LABEL[i].toLowerCase()}`),
    reason: (r: string) => (hi ? reasonHi(r) : r),
    message: (msg: string) => (hi ? messageHi(msg) : msg),
  };
}
