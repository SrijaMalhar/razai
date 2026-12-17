import { useEffect, useMemo, useState } from 'react';
import { Authenticator } from '@aws-amplify/ui-react';
import '@aws-amplify/ui-react/styles.css';
import { AwsTransport, configureAws } from './api/aws';
import { RazaiApiError } from './api/transport';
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
      {({ signOut }) => <SignedIn signOut={() => signOut?.()} />}
    </Authenticator>
  );
}

function SignedIn({ signOut }: { signOut: () => void }) {
  const transport = useMemo(() => new AwsTransport(), []);
  const [me, setMe] = useState<Me>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    transport
      .call<Me>('me')
      .then(setMe)
      .catch((e) => setError(e instanceof RazaiApiError ? e.message : 'Could not load your account.'));
  }, [transport]);
  return (
    <Shell me={me} transport={transport} signOut={signOut} signOutLabel="Sign out">
      {error ? <div className="picker"><div className="error">{error}</div></div> : !me ? <div className="empty">Loading your account…</div> : undefined}
    </Shell>
  );
}
