/**
 * The few messages Razai sends a volunteer on Telegram. Short, in Hindi and English, and they only point
 * back to the app: a re-route is still a suggestion the volunteer accepts there, never applied from a chat.
 */
import { ITEM_LABEL, type Bundle, type RedirectSuggestion } from './types.js';

const HINDI: Record<Bundle['item'], string> = { BLANKET: 'कंबल', JACKET_ADULT: 'बड़ों की जैकेट', JACKET_CHILD: 'बच्चों की जैकेट', THERMAL: 'थर्मल' };

const clockIst = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

export function redirectAlert(s: RedirectSuggestion, b: Pick<Bundle, 'item' | 'qty'>, fromName: string, toName: string): string {
  const what = `${b.qty} ${ITEM_LABEL[b.item].toLowerCase()}`;
  const km = s.extraKm > 0 ? ` (about ${s.extraKm} km extra)` : s.extraKm < 0 ? ` (about ${-s.extraKm} km shorter)` : '';
  return [
    `${fromName} no longer needs your ${what}. ${toName} does${km}.`,
    'Open Razai to take them there, or keep your route. Nothing changes until you choose.',
    '',
    `${fromName} को अब आपके ${b.qty} ${HINDI[b.item]} नहीं चाहिए। ${toName} को चाहिए। Razai खोलकर चुनें: वहाँ ले जाएँ या अपना रास्ता रखें।`,
  ].join('\n');
}

export function holdEndingAlert(b: Pick<Bundle, 'id' | 'holdExpiresAt'>, pointName: string): string {
  const at = b.holdExpiresAt ? clockIst(b.holdExpiresAt) : 'soon';
  return [
    `Your hold on ${b.id} at ${pointName} ends at ${at}. Scan it at the desk before then, or give it back in Razai so someone else can take it.`,
    '',
    `${pointName} पर ${b.id} आपके लिए ${at} तक रुका है। उससे पहले डेस्क पर स्कैन करें, या Razai में लौटा दें।`,
  ].join('\n');
}
