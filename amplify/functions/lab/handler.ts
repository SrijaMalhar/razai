/**
 * The public "Try to break it" page (Lambda function URL, no sign-in). Each POST (?volunteers=250, 500 or 1000) runs
 * one lab: a throwaway drive in the real table, every volunteer claiming the same bundle at once, a need dropping mid-ride with the re-route coming back through DynamoDB
 * Streams, the books checked after each step, then every record deleted (packages/core/src/lab.ts).
 * labGate lets one run through at a time, 15 seconds apart and 60 an hour, so the page can't be used to hammer the table.
 */
import { Agent } from 'node:https';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { labDone, labGate, runLab, toClientError } from '@razai/core';
import { env } from '../shared/runtime';

interface UrlEvent {
  requestContext?: { http?: { method?: string } };
  queryStringParameters?: Record<string, string | undefined>;
}

// Up to 1,000 claims leave at once. The SDK's default of 50 sockets would queue most of them inside this function
// and count the queue as claim time, so the lab gets its own client with room for all of them. maxFreeSockets matters
// as much: Node keeps only 256 idle sockets by default, so after each claim's first read every socket past 256 was
// closed and the next call waited for a new TLS handshake: the likely reason the first live run topped out near 256 at a time.
const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: process.env.AWS_REGION,
    requestHandler: new NodeHttpHandler({ httpsAgent: new Agent({ keepAlive: true, maxSockets: 1000, maxFreeSockets: 1000 }) }),
  }),
  { marshallOptions: { removeUndefinedValues: true } },
);

function reply(status: number, body: unknown) {
  return { statusCode: status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) };
}

export const handler = async (event: UrlEvent, context?: { awsRequestId?: string }) => {
  if (event.requestContext?.http?.method !== 'POST') return reply(405, { ok: false, error: { code: 'INVALID_INPUT', message: 'Use POST' } });
  const table = env('RAZAI_TABLE');
  try {
    await labGate(doc, table);
    const volunteers = Number(event.queryStringParameters?.volunteers ?? 250);
    const result = await runLab({ doc, table, ranOn: 'aws', region: process.env.AWS_REGION, requestId: context?.awsRequestId, streamWaitMs: 8_000, volunteers }).finally(() =>
      labDone(doc, table).catch(() => undefined),
    );
    const errors: Record<string, number> = {};
    for (const t of [...result.race.taps, ...result.fill.taps]) if (t.error) errors[t.error] = (errors[t.error] ?? 0) + 1;
    if (Object.keys(errors).length) console.error('[lab] unexpected tap errors', JSON.stringify(errors));
    console.log(JSON.stringify({ lab: result.runId, volunteers, retapped: result.race.retapped, ms: result.ms, winner: result.race.winner, naive: result.race.naive?.toldYours, reroute: result.reroute.heardAfterMs, via: result.reroute.via }));
    return reply(200, { ok: true, result });
  } catch (e) {
    const error = toClientError(e);
    if (error.code === 'INTERNAL') console.error('[lab]', e);
    return reply(error.code === 'BUSY_RETRY' ? 429 : error.code === 'INTERNAL' ? 500 : 400, { ok: false, error });
  }
};
