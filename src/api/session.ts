import { createContext, useContext } from 'react';
import type { Transport } from './transport';

export interface Me {
  userId: string;
  role: 'coordinator' | 'volunteer' | 'caretaker';
  name: string;
  shelterId?: string;
  /** A shared demo account opened through the judge pass. */
  demo?: boolean;
}

export interface Session {
  me?: Me;
  transport: Transport;
  signOut: () => void;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('No session');
  return s;
}

export function newRequestId(): string {
  return crypto.randomUUID();
}
