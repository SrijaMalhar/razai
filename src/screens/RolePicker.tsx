import { useEffect, useState } from 'react';
import type { Me } from '../api/session';

/** Local mode only. In AWS, people sign in with Cognito and their role comes from their account. */
export function RolePicker({ onPick, autoRole }: { onPick: (me: Me) => void; autoRole?: Me['role'] }) {
  const [users, setUsers] = useState<Me[]>();
  const [err, setErr] = useState<string>();
  const [resetting, setResetting] = useState(false);
  useEffect(() => {
    fetch('/local/users')
      .then((r) => r.json())
      .then((d) => setUsers(d.users))
      .catch(() => setErr('The local API is not running. Start it with: npm run dev:api'));
  }, []);
  // The judge pass: open that role's first demo account without asking.
  useEffect(() => {
    const first = autoRole && users?.find((u) => u.role === autoRole);
    if (first) onPick(first);
  }, [autoRole, users, onPick]);
  if (err) return <div className="picker"><div className="error">{err}</div></div>;
  if (!users) return <div className="empty">Loading demo accounts…</div>;
  const group = (role: Me['role']) => users.filter((u) => u.role === role);
  return (
    <div className="picker">
      <h1>Who's using Razai?</h1>
      <p className="muted" style={{ marginTop: 6 }}>
        Local mode: demo accounts on seeded data. Open each role in its own tab to see live updates.
      </p>
      <div className="roles">
        {(['coordinator', 'volunteer', 'caretaker'] as const).map((role) => (
          <div key={role} className="card col">
            <h2 style={{ textTransform: 'capitalize' }}>{role}</h2>
            <p className="faint">
              {role === 'coordinator' ? 'Sees every shelter, bundle and run.' : role === 'volunteer' ? 'Claims runs, picks up, delivers.' : 'Updates one shelter’s needs and confirms deliveries.'}
            </p>
            {group(role).map((u) => (
              <button key={u.userId} className="btn ghost role" onClick={() => onPick(u)}>{u.name}</button>
            ))}
          </div>
        ))}
      </div>
      <button
        className="btn ghost small"
        style={{ marginTop: 18 }}
        disabled={resetting}
        onClick={async () => {
          setResetting(true);
          await fetch('/local/reset', { method: 'POST' });
          setResetting(false);
        }}
      >
        {resetting ? 'Resetting…' : 'Reset demo data'}
      </button>
    </div>
  );
}
