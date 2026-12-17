import { useState } from 'react';
import { useSession } from '../api/session';
import { useAction } from '../api/useLive';
import { useLang } from '../lib/i18n';

interface LinkCode {
  code: string;
  expiresAt: string;
  botUsername?: string;
}

/** Caretakers can update needs by Hindi voice note on Telegram. This links their chat to their account. */
export function TelegramLink() {
  const { transport } = useSession();
  const { run, busy, error } = useAction();
  const [link, setLink] = useState<LinkCode>();
  const { t, message } = useLang();

  if (transport.mode !== 'aws') {
    return (
      <div className="card tg">
        <b>{t('Update by voice note', 'वॉइस नोट से अपडेट करें')}</b>
        <div className="faint">
          {t('Telegram voice notes work on the AWS build. In local mode, use the steppers above.', 'Telegram वॉइस नोट AWS वाले वर्ज़न पर चलते हैं। लोकल मोड में ऊपर के − / + बटन इस्तेमाल करें।')}
        </div>
      </div>
    );
  }
  return (
    <div className="card tg">
      <b>{t('Update by voice note', 'वॉइस नोट से अपडेट करें')}</b>
      <div className="faint">
        {t(
          'Send a Hindi or English voice note on Telegram, like “बीस और कंबल चाहिए”. You confirm the change before it counts.',
          'Telegram पर हिंदी या अंग्रेज़ी में वॉइस नोट भेजें, जैसे “बीस और कंबल चाहिए”। बदलाव तभी गिना जाएगा जब आप उसे पक्का करेंगे।',
        )}
      </div>
      {!link ? (
        <button className="btn ghost" disabled={busy === 'tg'} onClick={async () => setLink(await run<LinkCode>('tg', 'telegramLinkCode', {}))}>
          {busy === 'tg' ? t('Getting a code…', 'कोड ले रहे हैं…') : t('Connect Telegram', 'Telegram जोड़ें')}
        </button>
      ) : link.botUsername ? (
        <div className="col">
          <a className="btn" href={`https://t.me/${link.botUsername}?start=${link.code}`} target="_blank" rel="noreferrer">
            {t(`Open @${link.botUsername}`, `@${link.botUsername} खोलें`)}
          </a>
          <div className="faint">
            {t('Or send', 'या')} <code>/start {link.code}</code> {t(`to @${link.botUsername}. The code works once, for 15 minutes.`, `@${link.botUsername} को भेजें। कोड एक बार, 15 मिनट तक चलेगा।`)}
          </div>
        </div>
      ) : (
        <div className="faint">{t('The Telegram bot is not set up yet. Ask your coordinator to run the Telegram setup.', 'Telegram बॉट अभी सेट नहीं है। कोऑर्डिनेटर से Telegram सेटअप चलाने को कहें।')}</div>
      )}
      {error && <div className="error">{message(error.message)}</div>}
    </div>
  );
}
