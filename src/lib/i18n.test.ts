import { describe, expect, it } from 'vitest';
import { agoHi, messageHi, reasonHi } from './i18n';

describe('Hindi for the phone screens', () => {
  it('translates every shape of priority reason the core writes', () => {
    expect(reasonHi('Needs 30 more blankets')).toBe('30 और कंबल चाहिए');
    expect(reasonHi("Needs 5 more children's jackets")).toBe('5 और बच्चों की जैकेट चाहिए');
    expect(reasonHi('Drops to 5°C by 5 AM')).toBe('सुबह 5 बजे तक 5°C तक ठंड');
    expect(reasonHi('Drops to 4°C by 2 AM')).toBe('रात 2 बजे तक 4°C तक ठंड');
    expect(reasonHi('Drops to 6°C tonight')).toBe('आज रात 6°C तक ठंड');
    expect(reasonHi('Has children and elderly residents')).toBe('यहाँ बच्चे और बुज़ुर्ग हैं');
    expect(reasonHi('Nearly full: 76 of 80')).toBe('लगभग भरा: 80 में से 76');
    expect(reasonHi('1.7 km ride')).toBe('1.7 किमी का सफ़र');
    expect(reasonHi('Need confirmed 4 h ago, so counted at 74%')).toBe('ज़रूरत 4 घंटे पहले पक्की हुई थी, इसलिए 74% गिनी गई');
  });

  it('translates the messages a volunteer sees when a claim or code fails', () => {
    expect(messageHi('Ravi reserved this a moment ago. Pick your next best run below.')).toBe(
      'Ravi ने अभी-अभी यह ले लिया। नीचे अगला सबसे अच्छा रन चुनें।',
    );
    expect(messageHi("That code doesn't match. 1 try left.")).toBe('कोड मेल नहीं खाया। 1 कोशिश बाकी।');
    expect(messageHi('This label is B-1, but your run is B-2')).toBe('यह लेबल B-1 है, पर आपका रन B-2 है');
  });

  it('translates redirect reasons, including the priority reasons inside them', () => {
    expect(messageHi('Roshanara shelter no longer needs these. Kashmere Gate shelter: Needs 30 more blankets, Has children.')).toBe(
      'Roshanara shelter को अब इनकी ज़रूरत नहीं। Kashmere Gate shelter: 30 और कंबल चाहिए, यहाँ बच्चे हैं।',
    );
  });

  it('leaves anything it does not know as the server wrote it', () => {
    expect(messageHi('Something new')).toBe('Something new');
    expect(reasonHi('A new reason')).toBe('A new reason');
  });

  it('says how long ago in Hindi', () => {
    const now = Date.parse('2026-12-17T18:00:00Z');
    expect(agoHi('2026-12-17T17:59:50Z', now)).toBe('अभी');
    expect(agoHi('2026-12-17T17:48:00Z', now)).toBe('12 मिनट पहले');
    expect(agoHi('2026-12-17T14:30:00Z', now)).toBe('3 घंटे 30 मिनट पहले');
  });
});
