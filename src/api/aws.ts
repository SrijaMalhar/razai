/**
 * The real AWS backend: AppSync (Amplify Gen 2) with Cognito sign-in.
 * Loaded only when amplify_outputs.json exists, so local mode never pulls in the Amplify libraries.
 */
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/api';
import { RazaiApiError, type ApiError, type Transport } from './transport';

const READS = new Set(['me', 'dashboard', 'myRuns', 'incoming', 'bundleHistory']);

const VIEW = /* GraphQL */ `query View($op: String!, $input: AWSJSON) { view(op: $op, input: $input) }`;
const ACT = /* GraphQL */ `mutation Act($op: String!, $input: AWSJSON) { act(op: $op, input: $input) }`;
const ON_CHANGE = /* GraphQL */ `subscription OnChange { onChange { driveId kind at bundleId shelterId } }`;

type Reply = { ok?: boolean; result?: unknown; error?: ApiError };
type GqlResult = { data?: Record<string, unknown>; errors?: { message: string }[] };
type Sub = { subscribe(o: { next: (v: GqlResult) => void; error: (e: unknown) => void }): { unsubscribe(): void } };

export function configureAws(outputs: Record<string, unknown>) {
  Amplify.configure(outputs);
}

export class AwsTransport implements Transport {
  mode = 'aws' as const;
  private readonly client = generateClient();

  async call<T>(op: string, input: Record<string, unknown> = {}): Promise<T> {
    const read = READS.has(op);
    let res: GqlResult;
    try {
      res = (await this.client.graphql({ query: read ? VIEW : ACT, variables: { op, input: JSON.stringify(input) } })) as GqlResult;
    } catch (e) {
      // Amplify throws the GraphQL result itself when it carries errors.
      const errors = (e as GqlResult)?.errors;
      const message = errors?.[0]?.message;
      if (message && /unauthori[sz]ed|not authorized/i.test(message)) {
        throw new RazaiApiError({ code: 'SIGNED_OUT', message: 'Your sign-in expired. Sign in again.' });
      }
      throw new RazaiApiError({ code: 'OFFLINE', message: 'Can’t reach the server. Check your connection.' });
    }
    const raw = res.data?.[read ? 'view' : 'act'];
    const body = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Reply | undefined;
    if (!body?.ok) throw new RazaiApiError(body?.error ?? { code: 'INTERNAL', message: 'Unexpected response' });
    return body.result as T;
  }

  onChange(cb: (c: { kind: string; bundleId?: string; shelterId?: string }) => void) {
    const sub = (this.client.graphql({ query: ON_CHANGE }) as unknown as Sub).subscribe({
      next: (v) => {
        const c = v.data?.onChange as { kind: string } | undefined;
        if (c) cb(c);
      },
      // The screens also refresh every 30 s, so a dropped socket only slows updates down.
      error: (e) => console.warn('[live] subscription error', e),
    });
    return () => sub.unsubscribe();
  }
}
