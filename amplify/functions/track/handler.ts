/**
 * The donor page's lookup (Lambda function URL, no sign-in): GET ?code=D-7KQ2-M9XA.
 * Read-only on the ledger table. Answers only where each bundle of that donation is; see Ledger.trackDonation.
 */
import { toClientError } from '@razai/core';
import { ledger } from '../shared/runtime';

interface UrlEvent {
  requestContext?: { http?: { method?: string } };
  queryStringParameters?: Record<string, string | undefined>;
}

const L = ledger();

function reply(status: number, body: unknown) {
  return {
    statusCode: status,
    // A donation moves through the night; a minute of caching is plenty and spares the table.
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' },
    body: JSON.stringify(body),
  };
}

export const handler = async (event: UrlEvent) => {
  if (event.requestContext?.http?.method && event.requestContext.http.method !== 'GET') {
    return reply(405, { ok: false, error: { code: 'INVALID_INPUT', message: 'Use GET' } });
  }
  const code = (event.queryStringParameters?.code ?? '').slice(0, 20);
  try {
    return reply(200, { ok: true, result: await L.trackDonation(code) });
  } catch (e) {
    const error = toClientError(e);
    if (error.code === 'INTERNAL') console.error('[track]', e);
    return reply(error.code === 'NOT_FOUND' ? 404 : error.code === 'INTERNAL' ? 500 : 400, { ok: false, error });
  }
};
