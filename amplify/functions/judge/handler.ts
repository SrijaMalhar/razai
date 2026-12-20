/**
 * The judge pass (Lambda function URL, no sign-in): POST ?as=coordinator, volunteer or caretaker.
 * Makes sure that role's shared demo account exists, gives it a fresh random password, and returns the
 * username and password for the browser to sign in with straight away. Nothing is stored or logged.
 * It only opens while the live drive is the demo drive, and the service shuts these accounts out of any other.
 */
import { randomBytes } from 'node:crypto';
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminEnableUserCommand,
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';
import { RazaiError, isDemoDrive, isJudgeRole, judgeAccount, judgeGate, toClientError } from '@razai/core';
import { doc, env, ledger } from '../shared/runtime';

interface UrlEvent {
  requestContext?: { http?: { method?: string } };
  queryStringParameters?: Record<string, string | undefined>;
}

const L = ledger();
const cognito = new CognitoIdentityProviderClient({ region: process.env.AWS_REGION });

function reply(status: number, body: unknown) {
  return { statusCode: status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) };
}

/** Meets the pool's policy (upper, lower, digit, symbol, 8+) and is never the same twice. */
function password(): string {
  return `Rz-${randomBytes(18).toString('base64url')}a7!`;
}

async function ensureUser(pool: string, email: string, group: string, pw: string): Promise<string> {
  try {
    await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: pool,
        Username: email,
        MessageAction: 'SUPPRESS',
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
        ],
      }),
    );
  } catch (e) {
    if (!(e instanceof UsernameExistsException)) throw e;
  }
  // pilot:setup turns these accounts off for a real drive; the demo coming back turns them on again here.
  await cognito.send(new AdminEnableUserCommand({ UserPoolId: pool, Username: email }));
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: pool, Username: email, Password: pw, Permanent: true }));
  await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: pool, Username: email, GroupName: group }));
  const user = await cognito.send(new AdminGetUserCommand({ UserPoolId: pool, Username: email }));
  const sub = user.UserAttributes?.find((a) => a.Name === 'sub')?.Value;
  if (!sub) throw new Error('The demo account has no id');
  return sub;
}

export const handler = async (event: UrlEvent) => {
  if (event.requestContext?.http?.method !== 'POST') return reply(405, { ok: false, error: { code: 'INVALID_INPUT', message: 'Use POST' } });
  const role = event.queryStringParameters?.as;
  try {
    if (!isJudgeRole(role)) throw new RazaiError('INVALID_INPUT', 'Pick coordinator, volunteer or caretaker');
    const { shelters } = await L.snapshot();
    if (!isDemoDrive(shelters)) {
      throw new RazaiError('NOT_HOLDER', 'A real drive is running on Razai right now, so the demo is closed. The lab, the replay and the donor page are still open.');
    }
    await judgeGate(doc, env('RAZAI_TABLE'));
    const account = judgeAccount(role, shelters);
    const pw = password();
    const userId = await ensureUser(env('USER_POOL_ID'), account.email, role, pw);
    await L.putProfile({ userId, ...account.profile });
    if (role === 'volunteer') await L.ensureVolunteer(userId, account.profile.name);
    console.log(JSON.stringify({ judge: role }));
    return reply(200, { ok: true, result: { username: account.email, password: pw, role } });
  } catch (e) {
    const error = toClientError(e);
    if (error.code === 'INTERNAL') console.error('[judge]', e);
    return reply(error.code === 'INTERNAL' ? 500 : error.code === 'BUSY_RETRY' ? 429 : error.code === 'NOT_HOLDER' ? 409 : 400, { ok: false, error });
  }
};
