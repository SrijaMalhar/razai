/**
 * The public "Try to break it" page (Lambda function URL, no sign-in). Each POST runs one lab: a throwaway drive in
 * the real table, fifty claims at once, a need dropping mid-ride with the re-route coming back through DynamoDB
 * Streams, the books checked after each step, then every record deleted (packages/core/src/lab.ts).
 * labGate lets one run through every 15 seconds and 60 an hour, so the page can't be used to hammer the table.
 */
import { labGate, runLab, toClientError } from '@razai/core';
import { doc, env } from '../shared/runtime';

interface UrlEvent {
  requestContext?: { http?: { method?: string } };
}

function reply(status: number, body: unknown) {
  return { statusCode: status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body: JSON.stringify(body) };
}

export const handler = async (event: UrlEvent, context?: { awsRequestId?: string }) => {
  if (event.requestContext?.http?.method !== 'POST') return reply(405, { ok: false, error: { code: 'INVALID_INPUT', message: 'Use POST' } });
  const table = env('RAZAI_TABLE');
  try {
    await labGate(doc, table);
    const result = await runLab({ doc, table, ranOn: 'aws', region: process.env.AWS_REGION, requestId: context?.awsRequestId, streamWaitMs: 8_000 });
    console.log(JSON.stringify({ lab: result.runId, ms: result.ms, winner: result.race.winner, naive: result.race.naive?.toldYours, reroute: result.reroute.heardAfterMs, via: result.reroute.via }));
    return reply(200, { ok: true, result });
  } catch (e) {
    const error = toClientError(e);
    if (error.code === 'INTERNAL') console.error('[lab]', e);
    return reply(error.code === 'BUSY_RETRY' ? 429 : error.code === 'INTERNAL' ? 500 : 400, { ok: false, error });
  }
};
