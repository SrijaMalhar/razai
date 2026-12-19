import { useEffect, useRef, useState } from 'react';
import type { Item, Need } from '@razai/core/types';
import { ITEM_HINDI } from '@razai/core/voice';
import { useLang } from '../lib/i18n';
import { ITEM_LABEL } from '../lib/format';
import { type Heard, type Recognition, firstTranscript, heardToProposal, recognitionCtor, recognitionLang, speechSupported } from '../lib/speech';

type State =
  | { kind: 'idle' }
  | { kind: 'listening' }
  | { kind: 'heard'; heard: Heard }
  | { kind: 'nothing'; transcript: string }
  | { kind: 'error' };

/**
 * "Speak your need" on the caretaker's own phone. The phone's speech recognition turns Hindi or English
 * into text on the device (no Amazon Transcribe, no sign-in, no extra cost); the same keyword parser that
 * reads typed and Telegram notes proposes the change; nothing moves until the caretaker taps Yes.
 * Shown only where the browser offers speech recognition.
 */
export function VoiceNeed({ needs, onApply, busy }: {
  needs: Need[];
  onApply: (item: Item, to: number) => Promise<void>;
  busy: boolean;
}) {
  const { t, lang, item: itemName } = useLang();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const recRef = useRef<Recognition | null>(null);
  const supported = speechSupported();

  useEffect(() => () => { try { recRef.current?.abort(); } catch { /* already gone */ } }, []);

  if (!supported) return null;

  const listen = () => {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    recRef.current = rec;
    rec.lang = recognitionLang(lang);
    rec.continuous = false;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      const transcript = firstTranscript(e);
      const heard = heardToProposal(transcript, needs);
      setState(heard.changes.length ? { kind: 'heard', heard } : { kind: 'nothing', transcript });
    };
    rec.onerror = () => setState({ kind: 'error' });
    rec.onend = () => setState((s) => (s.kind === 'listening' ? { kind: 'nothing', transcript: '' } : s));
    try {
      rec.start();
      setState({ kind: 'listening' });
    } catch {
      setState({ kind: 'error' });
    }
  };

  const stop = () => { try { recRef.current?.stop(); } catch { /* already stopped */ } };
  const reset = () => setState({ kind: 'idle' });

  const apply = async (heard: Heard) => {
    for (const c of heard.changes) await onApply(c.item, c.to);
    reset();
  };

  return (
    <div className="voice-need card">
      <div className="spread">
        <div>
          <div style={{ fontWeight: 700 }}>{t('Say what you need', 'बोलकर बताएँ')}</div>
          <div className="faint">{t('Your phone turns your voice into text. No sign-in, no extra cost.', 'आपका फ़ोन आवाज़ को टेक्स्ट में बदलता है। न साइन-इन, न कोई ख़र्च।')}</div>
        </div>
        {state.kind === 'listening' ? (
          <button className="btn small warm" onClick={stop}>{t('Listening… tap to stop', 'सुन रहे हैं… रोकने के लिए दबाएँ')}</button>
        ) : (
          <button className="btn small" disabled={busy} onClick={listen} aria-label={t('Speak your need', 'बोलकर ज़रूरत बताएँ')}>🎙 {t('Speak', 'बोलें')}</button>
        )}
      </div>

      {state.kind === 'heard' && (
        <div className="voice-heard" role="status" style={{ marginTop: 12 }}>
          <div className="faint">{t('Heard', 'सुना')}: “{state.heard.transcript}”</div>
          <ul className="voice-changes">
            {state.heard.changes.map((c) => (
              <li key={c.item}>
                <strong>{lang === 'hi' ? ITEM_HINDI[c.item] : itemName(c.item)}</strong>{' '}
                <span className="faint">({lang === 'hi' ? ITEM_LABEL[c.item] : ITEM_HINDI[c.item]})</span>: {c.from} → <strong>{c.to}</strong>
              </li>
            ))}
          </ul>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn small" disabled={busy} onClick={() => void apply(state.heard)}>{t('Yes, save', 'हाँ, सेव करें')}</button>
            <button className="btn small ghost" disabled={busy} onClick={reset}>{t('No', 'नहीं')}</button>
          </div>
        </div>
      )}

      {state.kind === 'nothing' && (
        <div className="faint" role="status" style={{ marginTop: 10 }}>
          {state.transcript
            ? t(`Heard “${state.transcript}”, but no item and number in it. Try “twenty more blankets”.`, `सुना “${state.transcript}”, पर कोई चीज़ और संख्या नहीं मिली। कहें “बीस और कंबल”।`)
            : t('Did not catch that. Tap Speak and say, for example, “twenty more blankets”.', 'समझ नहीं आया। बोलें दबाकर कहें, जैसे “बीस और कंबल”।')}
        </div>
      )}

      {state.kind === 'error' && (
        <div className="faint" role="status" style={{ marginTop: 10 }}>
          {t('Could not use the microphone. You can set the number by hand below.', 'माइक इस्तेमाल नहीं हो सका। नीचे हाथ से संख्या डाल सकते हैं।')}
        </div>
      )}
    </div>
  );
}
