/**
 * The public pages' lookups (Lambda function URL, no sign-in), read-only on the ledger table:
 *   GET ?code=D-7KQ2-M9XA   where each bundle of that donation is (Ledger.trackDonation)
 *   GET ?report=night       the night report: totals, shelters, deliveries by time, seals (buildNightReport)
 */
import { buildNightReport, toClientError, type NightReport } from '@razai/core';
import { forecasts, ledger } from '../shared/runtime';

interface UrlEvent {
  requestContext?: { http?: { method?: string } };
  queryStringParameters?: Record<string, string | undefined>;
}

const L = ledger();

// The report reads the whole drive and re-checks every seal, so one warm function answers it at most once a minute.
let report: { at: number; body: NightReport } | undefined;
async function nightReport(): Promise<NightReport> {
  if (!report || Date.now() - report.at > 60_000) report = { at: Date.now(), body: await buildNightReport(L, forecasts) };
  return report.body;
}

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
    if (event.queryStringParameters?.report === 'night') return reply(200, { ok: true, result: await nightReport() });
    return reply(200, { ok: true, result: await L.trackDonation(code) });
  } catch (e) {
    const error = toClientError(e);
    if (error.code === 'INTERNAL') console.error('[track]', e);
    return reply(error.code === 'NOT_FOUND' ? 404 : error.code === 'INTERNAL' ? 500 : 400, { ok: false, error });
  }
};
