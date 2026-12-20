/**
 * The one Lambda behind the `view` query and the `act` mutation.
 * AppSync has already checked the Cognito token; here we look up the caller's role and run the operation.
 */
import { RazaiError, RazaiService, toClientError, type Caller, type Profile } from '@razai/core';
import { forecasts, ledger, publish } from '../shared/runtime';
import { roads } from '../shared/roads';
import { recordOp } from '../shared/metrics';
import { subscribeDonor } from '../shared/receipts';
import { botConfigured, botSecret } from '../shared/telegram';

interface AppSyncEvent {
  arguments: { op: string; input?: unknown };
  identity?: { sub?: string; claims?: Record<string, unknown> } | null;
  /** What Amplify's Lambda resolver sends: "Query" for view, "Mutation" for act. */
  typeName?: string;
  /** What a plain AppSync direct Lambda resolver sends instead. */
  info?: { parentTypeName?: string };
}

const L = ledger({ withTimers: true });
const service = new RazaiService({ ledger: L, forecasts, publish, roads });

/** Role comes from the ledger's profile record, which only the seed script or a coordinator can set. */
async function callerFor(identity: AppSyncEvent['identity']): Promise<Caller> {
  const sub = identity?.sub;
  if (!sub) throw new RazaiError('INVALID_INPUT', 'Sign in first');
  const existing = await L.getProfile(sub);
  if (existing) return { userId: existing.userId, role: existing.role, name: existing.name, shelterId: existing.shelterId, demo: existing.demo };
  // First visit after sign-up: everyone starts as a volunteer.
  const given = typeof identity?.claims?.given_name === 'string' ? identity.claims.given_name.trim().slice(0, 40) : '';
  const profile: Profile = { userId: sub, role: 'volunteer', name: given || 'Volunteer' };
  await L.putProfile(profile);
  return profile;
}

function parse(input: unknown): Record<string, unknown> {
  if (typeof input === 'string') {
    try {
      return JSON.parse(input) as Record<string, unknown>;
    } catch {
      throw new RazaiError('INVALID_INPUT', 'Input is not JSON');
    }
  }
  return input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
}

export const handler = async (event: AppSyncEvent) => {
  const { op } = event.arguments;
  const started = Date.now();
  try {
    const isWrite = service.isWrite(op);
    if (isWrite === undefined) throw new RazaiError('INVALID_INPUT', `Unknown operation ${op}`);
    if (isWrite !== ((event.typeName ?? event.info?.parentTypeName) === 'Mutation')) {
      throw new RazaiError('INVALID_INPUT', isWrite ? `${op} changes data, send it as a mutation` : `${op} is a read, send it as a query`);
    }
    const caller = await callerFor(event.identity);
    const input = parse(event.arguments.input);
    let result = await service.call(op, input, caller);
    if (op === 'telegramLinkCode') {
      const bot = await botSecret();
      result = { ...(result as object), botUsername: botConfigured(bot) ? bot.botUsername : undefined };
    }
    if (op === 'logBundle' && typeof input.donorEmail === 'string' && input.donorEmail.includes('@')) {
      await subscribeDonor(input.donorEmail);
    }
    recordOp(op, 'ok', Date.now() - started);
    return { ok: true, result };
  } catch (e) {
    const error = toClientError(e);
    recordOp(op, error.code, Date.now() - started);
    if (error.code === 'INTERNAL') console.error(`[${op}]`, e);
    return { ok: false, error };
  }
};
