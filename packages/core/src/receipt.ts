import { ITEM_LABEL, type Bundle } from './types.js';

/** The donor's "your blanket reached X" email. Only facts the ledger recorded; nothing about the people who received it. */
export function receiptText(b: Bundle, shelterName: string, tempC?: number): { subject: string; body: string } {
  const what = `${b.qty} ${ITEM_LABEL[b.item].toLowerCase()}`;
  const when = b.verifiedAt
    ? new Date(b.verifiedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' })
    : 'just now';
  return {
    subject: `Your donation reached ${shelterName}`,
    body: [
      `Your donation of ${what} (bundle ${b.id}) reached ${shelterName}.`,
      `The shelter confirmed the handover on ${when} IST.`,
      ...(tempC === undefined ? [] : [`It was ${tempC}°C there at the time (Open-Meteo).`]),
      '',
      'Every bundle in this drive is tracked from the collection desk to the shelter, and only counted as delivered once the shelter confirms it.',
      '',
      'Thank you for keeping someone warm tonight.',
      '— Razai',
    ].join('\n'),
  };
}
