import { useMemo, useState } from 'react';
import { SessionContext, type Me } from './api/session';
import { LocalTransport, type Transport } from './api/transport';
import { RolePicker } from './screens/RolePicker';
import { Coordinator } from './screens/Coordinator';
import { Volunteer } from './screens/Volunteer';
import { Caretaker } from './screens/Caretaker';

const KEY = 'razai.me';

export function App() {
  // Each tab keeps its own demo identity, so three roles can run side by side.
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
            <button className="btn quiet" onClick={signOut}>Switch</button>
          </div>
        )}
      </header>
      {!me ? (
        <RolePicker
          onPick={(u) => {
            sessionStorage.setItem(KEY, JSON.stringify(u));
            setMe(u);
          }}
        />
      ) : me.role === 'coordinator' ? (
        <Coordinator />
      ) : me.role === 'volunteer' ? (
        <Volunteer />
      ) : (
        <Caretaker />
      )}
    </SessionContext.Provider>
  );
}
