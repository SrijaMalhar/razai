import { useMemo, useState, type ReactNode } from 'react';
import { SessionContext, type Me } from './api/session';
import { LocalTransport, type Transport } from './api/transport';
import { RolePicker } from './screens/RolePicker';
import { Coordinator } from './screens/Coordinator';
import { Volunteer } from './screens/Volunteer';
import { Caretaker } from './screens/Caretaker';
import { LangContext, saveLang, storedLang, type Lang } from './lib/i18n';

/** Header plus the screen for the signed-in role. Shared by local mode and the AWS build. */
export function Shell(props: { me?: Me; transport: Transport; signOut: () => void; signOutLabel: string; children?: ReactNode }) {
  const { me, transport, signOut } = props;
  const [lang, setLangState] = useState<Lang>(storedLang);
  const setLang = (l: Lang) => {
    saveLang(l);
    setLangState(l);
  };
  // Volunteers and caretakers can read their screen in Hindi; the coordinator screen is English.
  const hi = lang === 'hi' && me?.role !== 'coordinator';
  const signOutLabel = hi ? ({ Switch: 'बदलें', 'Sign out': 'साइन आउट' } as Record<string, string>)[props.signOutLabel] ?? props.signOutLabel : props.signOutLabel;
  return (
    <SessionContext.Provider value={{ me, transport, signOut }}>
      <LangContext.Provider value={{ lang: hi ? 'hi' : 'en', setLang }}>
        <header className="topbar">
          <a className="brand" href="#/" style={{ color: 'inherit', textDecoration: 'none' }}>
            <img src="/razai.svg" alt="" />
            Razai <small>{hi ? 'सर्दी की राहत, पहुँचाई और पक्की' : 'winter relief, delivered and verified'}</small>
          </a>
          <span className={`mode ${transport.mode}`}>{transport.mode === 'aws' ? 'Live on AWS' : 'Local mode'}</span>
          {me && (
            <div className="who">
              {me.role !== 'coordinator' && (
                <button className="btn quiet lang" lang={hi ? 'en' : 'hi'} aria-label={hi ? 'Switch to English' : 'हिंदी में देखें'} onClick={() => setLang(hi ? 'en' : 'hi')}>
                  {hi ? 'EN' : 'हिं'}
                </button>
              )}
              <span>{me.name}</span>
              <button className="btn quiet" onClick={signOut}>{signOutLabel}</button>
            </div>
          )}
        </header>
        {props.children ??
          (me?.role === 'coordinator' ? <Coordinator /> : me?.role === 'volunteer' ? <Volunteer /> : me?.role === 'caretaker' ? <Caretaker /> : null)}
      </LangContext.Provider>
    </SessionContext.Provider>
  );
}

const KEY = 'razai.me';

/** Local mode: pick a demo account; each browser tab keeps its own, so three roles can run side by side. */
export function App() {
  const [me, setMe] = useState<Me | undefined>(() => {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Me) : undefined;
  });
  const transport: Transport = useMemo(() => new LocalTransport(() => me?.userId), [me?.userId]);
  const signOut = () => {
    sessionStorage.removeItem(KEY);
    setMe(undefined);
  };
  return (
    <Shell me={me} transport={transport} signOut={signOut} signOutLabel="Switch">
      {!me ? (
        <RolePicker
          onPick={(u) => {
            sessionStorage.setItem(KEY, JSON.stringify(u));
            setMe(u);
          }}
        />
      ) : undefined}
    </Shell>
  );
}
