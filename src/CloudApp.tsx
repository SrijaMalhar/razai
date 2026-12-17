import { useEffect, useMemo, useState } from 'react';
import { Authenticator } from '@aws-amplify/ui-react';
import '@aws-amplify/ui-react/styles.css';
import { AwsTransport, configureAws } from './api/aws';
import { RazaiApiError } from './api/transport';
import { clearLast, lastSeenKey, loadLast, saveLast } from './api/lastSeen';
import type { Me } from './api/session';
import { Shell } from './App';

let configured = false;

/** The AWS build: Cognito sign-in, then the screen for the role stored in the ledger. */
export default function CloudApp({ outputs }: { outputs: Record<string, unknown> }) {
  if (!configured) {
    configureAws(outputs);
    configured = true;
  }
  return (
    <Authenticator
      signUpAttributes={['given_name']}
      formFields={{ signUp: { given_name: { label: 'First name', placeholder: 'Shown to your coordinator', order: 1 } } }}
      components={{
        Header: () => (
          <div className="auth-brand">
            <img src="/razai.svg" alt="" />
            <div>
              <b>Razai</b>
              <div className="faint">Winter relief, delivered and verified. New accounts start as volunteers.</div>
            </div>
          </div>
        ),
      }}
    >
      {({ signOut, user }) => (
        <SignedIn
          userId={user?.userId}
          signOut={() => {
            // A shared phone shouldn't show the next person what the last one saw.
            clearLast();
            signOut?.();
          }}
        />
      )}
    </Authenticator>
  );
}

function SignedIn({ signOut, userId }: { signOut: () => void; userId?: string }) {
  const transport = useMemo(() => new AwsTransport(), []);
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    // Who this is and their role, kept on the phone so the app still opens with no signal.
    const key = userId ? lastSeenKey('aws', userId, 'me') : undefined;
    transport
      .call<Me>('me')
      .then((m) => {
        setMe(m);
        if (key) saveLast(key, m);
      })
      .catch((e) => {
        const saved = key && e instanceof RazaiApiError && e.error.code === 'OFFLINE' ? loadLast<Me>(key) : undefined;
        if (saved) setMe(saved.value);
        else setError(e instanceof RazaiApiError ? e.message : 'Could not load your account.');
      });
  }, [transport, userId]);
  return (
    <Shell me={me} transport={transport} signOut={signOut} signOutLabel="Sign out">
      {error ? <div className="picker"><div className="error">{error}</div></div> : !me ? <div className="empty">Loading your account…</div> : undefined}
    </Shell>
  );
}
