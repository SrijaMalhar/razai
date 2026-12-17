import { useState } from 'react';
import { useSession } from '../api/session';
import { useAction } from '../api/useLive';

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

  if (transport.mode !== 'aws') {
    return (
      <div className="card tg">
        <b>Update by voice note</b>
        <div className="faint">Telegram voice notes work on the AWS build. In local mode, use the steppers below.</div>
      </div>
    );
  }
  return (
    <div className="card tg">
      <b>Update by voice note</b>
      <div className="faint">Send a Hindi or English voice note on Telegram, like “बीस और कंबल चाहिए”. You confirm the change before it counts.</div>
      {!link ? (
        <button className="btn ghost" disabled={busy === 'tg'} onClick={async () => setLink(await run<LinkCode>('tg', 'telegramLinkCode', {}))}>
          {busy === 'tg' ? 'Getting a code…' : 'Connect Telegram'}
        </button>
      ) : link.botUsername ? (
        <div className="col">
          <a className="btn" href={`https://t.me/${link.botUsername}?start=${link.code}`} target="_blank" rel="noreferrer">
            Open @{link.botUsername}
          </a>
          <div className="faint">
            Or send <code>/start {link.code}</code> to @{link.botUsername}. The code works once, for 15 minutes.
          </div>
        </div>
      ) : (
        <div className="faint">The Telegram bot is not set up yet. Ask your coordinator to run the Telegram setup.</div>
      )}
      {error && <div className="error">{error.message}</div>}
    </div>
  );
}
