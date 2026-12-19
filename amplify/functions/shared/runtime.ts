/**
 * What every Razai Lambda shares: the ledger on the real table, hold timers on EventBridge Scheduler,
 * and change notices sent to AppSync (signed with the function's own IAM role).
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  ConflictException,
  CreateScheduleCommand,
  DeleteScheduleCommand,
  ResourceNotFoundException,
  SchedulerClient,
  UpdateScheduleCommand,
  type CreateScheduleCommandInput,
} from '@aws-sdk/client-scheduler';
import { fromEnv } from '@aws-sdk/credential-provider-env';
import { Sha256 } from '@aws-crypto/sha256-js';
import { HttpRequest } from '@smithy/protocol-http';
import { SignatureV4 } from '@smithy/signature-v4';
import { Ledger, OpenMeteoForecasts, type ChangeNotice, type HoldScheduler } from '@razai/core';

export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

const region = process.env.AWS_REGION ?? 'ap-south-1';
/** A claim must never hang on a side call (timer, notice). Fail fast; the sweep and the 30 s refresh cover it. */
export const fastFail = { requestHandler: { connectionTimeout: 2_000, requestTimeout: 4_000 } };

export const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
  marshallOptions: { removeUndefinedValues: true },
});

// ------------------------------------------------------------------ change notices -> AppSync subscription

const PUBLISH = /* GraphQL */ `
  mutation Publish($driveId: String!, $kind: String!, $at: String!, $bundleId: String, $shelterId: String) {
    publishChange(driveId: $driveId, kind: $kind, at: $at, bundleId: $bundleId, shelterId: $shelterId) {
      driveId
      kind
      at
      bundleId
      shelterId
    }
  }
`;

const signer = new SignatureV4({ service: 'appsync', region, credentials: fromEnv(), sha256: Sha256 });

/**
 * Never throws: the write it reports has already been committed. If a notice is lost,
 * screens still refresh on their 30-second tick.
 */
export async function publish(c: ChangeNotice): Promise<void> {
  try {
    const endpoint = new URL(env('AMPLIFY_DATA_GRAPHQL_ENDPOINT'));
    const body = JSON.stringify({ query: PUBLISH, variables: c });
    const signed = await signer.sign(
      new HttpRequest({
        method: 'POST',
        protocol: endpoint.protocol,
        hostname: endpoint.hostname,
        path: endpoint.pathname,
        headers: { host: endpoint.hostname, 'content-type': 'application/json' },
        body,
      }),
    );
    const res = await fetch(endpoint, { method: 'POST', headers: signed.headers as Record<string, string>, body, signal: AbortSignal.timeout(4_000) });
    const out = (await res.json()) as { errors?: { message: string }[] };
    if (!res.ok || out.errors?.length) console.warn('[publish] AppSync refused the notice', res.status, out.errors?.[0]?.message);
  } catch (e) {
    console.warn('[publish] failed', (e as Error).message);
  }
}

// ------------------------------------------------------------------ hold timers on EventBridge Scheduler

const scheduler = new SchedulerClient({ region, ...fastFail });

/** One one-time schedule per bundle, named hold-<bundleId>. Claiming again just moves it. */
export const holdTimers: HoldScheduler = {
  async scheduleHoldExpiry(bundleId, at) {
    // Fire a few seconds after the hold ends, so the release always sees it as expired.
    const fireAt = new Date(Date.parse(at) + 5_000).toISOString().slice(0, 19);
    const input: CreateScheduleCommandInput = {
      Name: `hold-${bundleId}`,
      GroupName: env('HOLD_SCHEDULE_GROUP'),
      ScheduleExpression: `at(${fireAt})`,
      ScheduleExpressionTimezone: 'UTC',
      FlexibleTimeWindow: { Mode: 'OFF' },
      ActionAfterCompletion: 'DELETE',
      Target: {
        Arn: env('EXPIRE_FUNCTION_ARN'),
        RoleArn: env('HOLD_SCHEDULER_ROLE_ARN'),
        Input: JSON.stringify({ bundleId }),
        RetryPolicy: { MaximumRetryAttempts: 3 },
      },
    };
    try {
      await scheduler.send(new CreateScheduleCommand(input));
    } catch (e) {
      if (!(e instanceof ConflictException)) throw e;
      await scheduler.send(new UpdateScheduleCommand(input));
    }
  },
  async cancelHoldExpiry(bundleId) {
    try {
      await scheduler.send(new DeleteScheduleCommand({ Name: `hold-${bundleId}`, GroupName: env('HOLD_SCHEDULE_GROUP') }));
    } catch (e) {
      if (!(e instanceof ResourceNotFoundException)) throw e;
    }
  },
};

// ------------------------------------------------------------------ the ledger

export const forecasts = new OpenMeteoForecasts();

export function ledger(opts: { withTimers?: boolean; driveId?: string } = {}): Ledger {
  return new Ledger({
    doc,
    driveId: opts.driveId,
    table: env('RAZAI_TABLE'),
    holdMinutes: Number(process.env.RAZAI_HOLD_MINUTES ?? 20),
    scheduler: opts.withTimers ? holdTimers : undefined,
    forecasts: () => forecasts.cached(),
  });
}
