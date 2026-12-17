import { useMemo, useState, type ReactNode } from 'react';
import { SessionContext, type Me } from './api/session';
import { LocalTransport, type Transport } from './api/transport';
import { RolePicker } from './screens/RolePicker';
import { Coordinator } from './screens/Coordinator';
import { Volunteer } from './screens/Volunteer';
import { Caretaker } from './screens/Caretaker';

/** Header plus the screen for the signed-in role. Shared by local mode and the AWS build. */
export function Shell(props: { me?: Me; transport: Transport; signOut: () => void; signOutLabel: string; children?: ReactNode }) {
  const { me, transport, signOut } = props;
  return (
    <SessionContext.Provider value={{ me, transport, signOut }}>
      <header className="topbar">
        <div className="brand">
          <img src="/razai.svg" alt="" />
          Razai <small>winter relief, delivered and verified</small>
        </div>
        <span className={`mode ${transport.mode}`}>{transport.mode === 'aws' ? 'Live on AWS' : 'Local mode'}</span>
        {me && (
          <div className="who">
            <span>{me.name}</span>
            <button className="btn quiet" onClick={signOut}>{props.signOutLabel}</button>
          </div>
        )}
      </header>
      {props.children ??
        (me?.role === 'coordinator' ? <Coordinator /> : me?.role === 'volunteer' ? <Volunteer /> : me?.role === 'caretaker' ? <Caretaker /> : null)}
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
