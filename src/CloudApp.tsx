import { useEffect, useMemo, useRef, useState } from 'react';
import { Authenticator } from '@aws-amplify/ui-react';
import { signIn, signOut as amplifySignOut } from 'aws-amplify/auth';
import '@aws-amplify/ui-react/styles.css';
import { AwsTransport, configureAws } from './api/aws';
import { RazaiApiError } from './api/transport';
import { clearLast, lastSeenKey, loadLast, saveLast } from './api/lastSeen';
import type { Me } from './api/session';
import { Shell } from './App';
import { JUDGE_DOORS, judgeRoleFrom, openJudgeDoor, type JudgeRole } from './lib/judge';

let configured = false;

/** The AWS build: Cognito sign-in, then the screen for the role stored in the ledger. */
export default function CloudApp({ outputs }: { outputs: Record<string, unknown> }) {
  if (!configured) {
    configureAws(outputs);
    configured = true;
  }
  const judgeUrl = (outputs.custom as { judgeUrl?: string } | undefined)?.judgeUrl;
  const [asRole, setAsRole] = useState(() => (judgeUrl ? judgeRoleFrom(window.location.hash) : undefined));
  useEffect(() => {
    // A "switch role" link inside the app changes the hash without reloading.
    const on = () => judgeUrl && setAsRole(judgeRoleFrom(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, [judgeUrl]);
  if (asRole && judgeUrl) return <JudgeDoor key={asRole} url={judgeUrl} role={asRole} onOpen={() => setAsRole(undefined)} />;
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

/**
 * The judge pass: signs this browser in as the role's shared demo account, then opens the app. The password comes
 * from the judge door, goes straight to Cognito and is dropped; a visitor who taps again just gets a new one.
 */
function JudgeDoor({ url, role, onOpen }: { url: string; role: JudgeRole; onOpen: () => void }) {
  const [error, setError] = useState<string>();
  const started = useRef(false);
  const label = JUDGE_DOORS.find((d) => d.role === role)!.label;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const enter = async () => {
      // Whoever was signed in on this browser before steps aside, and what their screens kept goes with them.
      clearLast();
      await amplifySignOut().catch(() => undefined);
      // Two visitors tapping the same door in the same second can swap passwords under each other; one more try settles it.
      for (let attempt = 0; ; attempt++) {
        const account = await openJudgeDoor(url, role);
        try {
          const r = await signIn({ username: account.username, password: account.password });
          if (r.isSignedIn) return;
          throw new Error('The demo account asked for another step. Try again.');
        } catch (e) {
          if (attempt >= 1 || (e as { name?: string }).name !== 'NotAuthorizedException') throw e;
        }
      }
    };
    enter()
      .then(() => {
        window.history.replaceState(null, '', '#/app');
        onOpen();
      })
      .catch((e: Error) => setError(e.message || 'The demo could not be opened.'));
  }, [url, role, onOpen]);
  return (
    <div className="picker judge-door" role="status" aria-live="polite">
      {error ? (
        <>
          <div className="error">{error}</div>
          <p><a href="#/">Back to the start</a></p>
        </>
      ) : (
        <>
          <h1>Opening Razai as {label}</h1>
          <p className="muted">On the demo drive, with a shared demo account. No sign-up needed.</p>
        </>
      )}
    </div>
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
