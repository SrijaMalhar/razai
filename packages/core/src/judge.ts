/**
 * The judge pass: anyone on the public site can open the demo drive as its coordinator, a volunteer or a caretaker
 * with one tap, no account of their own. Three shared accounts stand behind it, one per role, each marked `demo` so
 * the service only ever lets it near the demo drive (see RazaiService.call). The Lambda behind the door
 * (amplify/functions/judge) gives each account a fresh password on every tap and hands it straight to the browser,
 * so no password is kept anywhere and one visitor can't lock the next one out by changing it.
 */
import { UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { RazaiError } from './errors.js';
import type { Profile, Role, Shelter } from './types.js';

export const JUDGE_ROLES = ['coordinator', 'volunteer', 'caretaker'] as const satisfies readonly Role[];
export type JudgeRole = (typeof JUDGE_ROLES)[number];

export function isJudgeRole(v: unknown): v is JudgeRole {
  return typeof v === 'string' && (JUDGE_ROLES as readonly string[]).includes(v);
}

/** The demo drive: every shelter on it was put there by the seed. A real drive (pilot:setup) has none of those. */
export function isDemoDrive(shelters: Pick<Shelter, 'seeded'>[]): boolean {
  return shelters.length > 0 && shelters.every((s) => s.seeded);
}

export interface JudgeAccount {
  email: string;
  profile: Omit<Profile, 'userId'>;
}

/** The Cognito username behind a role's door (the pool signs in with email). example.com never receives mail. */
export const judgeEmail = (role: JudgeRole) => `razai-judge+${role}@example.com`;

/** Who the visitor becomes for a role. The caretaker speaks for the busiest demo shelter (most people staying tonight). */
export function judgeAccount(role: JudgeRole, shelters: Shelter[]): JudgeAccount {
  const email = judgeEmail(role);
  if (role === 'coordinator') return { email, profile: { role, name: 'Guest coordinator', demo: true } };
  if (role === 'volunteer') return { email, profile: { role, name: 'Guest volunteer', demo: true } };
  const shelter = [...shelters].filter((s) => s.seeded).sort((a, b) => b.occupancy - a.occupancy || a.name.localeCompare(b.name))[0];
  if (!shelter) throw new RazaiError('NOT_FOUND', 'The demo drive has no shelters yet');
  return { email, profile: { role, name: `Guest caretaker, ${shelter.name}`, shelterId: shelter.id, demo: true } };
}

/**
 * At most `perMinute` passes a minute across every visitor (one conditional counter per minute), so the public door
 * can't be used to hammer the user pool. A refusal asks the visitor to wait a moment; nothing else is shared.
 */
export async function judgeGate(doc: DynamoDBDocumentClient, table: string, opts: { now?: Date; perMinute?: number } = {}): Promise<void> {
  const now = opts.now ?? new Date();
  try {
    await doc.send(
      new UpdateCommand({
        TableName: table,
        Key: { PK: 'JUDGE#GATE', SK: `MIN#${now.toISOString().slice(0, 16)}` },
        UpdateExpression: 'ADD passes :one SET kind = :k, #ttl = :ttl',
        ConditionExpression: 'attribute_not_exists(passes) OR passes < :max',
        ExpressionAttributeNames: { '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':max': opts.perMinute ?? 30, ':k': 'judge-gate', ':ttl': Math.floor(now.getTime() / 1000) + 600 },
      }),
    );
  } catch (e) {
    if ((e as { name?: string }).name === 'ConditionalCheckFailedException') {
      throw new RazaiError('BUSY_RETRY', 'A lot of people are opening the demo right now. Try again in a minute.');
    }
    throw e;
  }
}
