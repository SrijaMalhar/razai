/**
 * Local mode: the same RazaiService and stream handler that run in AWS Lambda, served over HTTP
 * against DynamoDB Local. Used for development and for offline rehearsal of the demo.
 * Nothing here pretends to be AWS: the web app shows a "Local mode" badge when it talks to this server.
 */
import http from 'node:http';
import { DescribeTableCommand, ResourceNotFoundException } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBStreamsClient,
  DescribeStreamCommand,
  GetRecordsCommand,
  GetShardIteratorCommand,
} from '@aws-sdk/client-dynamodb-streams';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import {
  Ledger,
  OpenMeteoForecasts,
  RazaiService,
  SeededForecasts,
  DEMO,
  createTable,
  handleStream,
  labDone,
  labGate,
  localClients,
  runLab,
  seedDemo,
  toClientError,
  type Caller,
  type ChangeNotice,
  type ForecastProvider,
  type HoldScheduler,
} from '@razai/core';

const PORT = Number(process.env.PORT ?? 8787);
const TABLE = process.env.RAZAI_TABLE ?? 'razai-local';
const ENDPOINT = process.env.DDB_ENDPOINT ?? 'http://127.0.0.1:8000';
const SEEDED_WEATHER = process.argv.includes('--seeded-weather') || process.env.RAZAI_SEEDED_WEATHER === '1';

const { client, doc } = localClients(ENDPOINT);

// ---------------------------------------------------------------- realtime (SSE)
const listeners = new Set<http.ServerResponse>();
async function publish(c: ChangeNotice) {
  const line = `data: ${JSON.stringify(c)}\n\n`;
  for (const res of listeners) res.write(line);
}

// ---------------------------------------------------------------- hold expiry timers (EventBridge Scheduler in AWS)
let ledgerRef: Ledger;
const timers = new Map<string, NodeJS.Timeout>();
const scheduler: HoldScheduler = {
  async scheduleHoldExpiry(bundleId, at) {
    clearTimeout(timers.get(bundleId));
    const ms = Math.max(0, Date.parse(at) - Date.now()) + 500;
    timers.set(
      bundleId,
      setTimeout(async () => {
        timers.delete(bundleId);
        if (await ledgerRef.release({ bundleId, reason: 'EXPIRED', actor: 'system' })) {
          await publish({ driveId: ledgerRef.driveId, kind: 'holdExpired', at: new Date().toISOString(), bundleId });
        }
      }, ms),
    );
  },
  async cancelHoldExpiry(bundleId) {
    clearTimeout(timers.get(bundleId));
    timers.delete(bundleId);
  },
};

const forecasts: ForecastProvider = SEEDED_WEATHER ? new SeededForecasts(DEMO.seededLows) : new OpenMeteoForecasts();
const holdMinutes = Number(process.env.RAZAI_HOLD_MINUTES ?? 20);
const ledger = new Ledger({ doc, table: TABLE, scheduler, holdMinutes, forecasts: () => forecasts.cached() });
ledgerRef = ledger;
const service = new RazaiService({ ledger, forecasts, publish });

// ---------------------------------------------------------------- DynamoDB Local stream -> same handler as the Lambda
/** Set by a reset: the table was dropped and made again, so the old stream is gone. */
let streamStale = false;

async function pollStream() {
  const streams = new DynamoDBStreamsClient({ endpoint: ENDPOINT, region: 'ap-south-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' } });
  let arn: string | undefined;
  const iterators = new Map<string, string | undefined>();
  const refreshShards = async () => {
    const desc = await client.send(new DescribeTableCommand({ TableName: TABLE }));
    if (desc.Table?.LatestStreamArn !== arn) {
      arn = desc.Table?.LatestStreamArn;
      iterators.clear();
    }
    if (!arn) return;
    const s = await streams.send(new DescribeStreamCommand({ StreamArn: arn }));
    for (const shard of s.StreamDescription?.Shards ?? []) {
      if (!shard.ShardId || iterators.has(shard.ShardId)) continue;
      const it = await streams.send(new GetShardIteratorCommand({ StreamArn: arn, ShardId: shard.ShardId, ShardIteratorType: 'LATEST' }));
      iterators.set(shard.ShardId, it.ShardIterator);
    }
  };
  await refreshShards();
  if (!arn) return console.warn('No stream on the local table; re-routing will not run.');
  let ticks = 0;
  setInterval(async () => {
    try {
      if (streamStale || ++ticks % 20 === 0) {
        streamStale = false;
        await refreshShards();
      }
      for (const [shard, it] of iterators) {
        if (!it) continue;
        const out = await streams.send(new GetRecordsCommand({ ShardIterator: it }));
        iterators.set(shard, out.NextShardIterator);
        const recs = (out.Records ?? []).map((r: (typeof out.Records & object)[number]) => ({
          eventName: r.eventName,
          newImage: r.dynamodb?.NewImage ? unmarshall(r.dynamodb.NewImage as never) : undefined,
          oldImage: r.dynamodb?.OldImage ? unmarshall(r.dynamodb.OldImage as never) : undefined,
        }));
        if (recs.length) {
          const actions = await handleStream(recs, {
            ledger,
            // A lab run (#/lab) is its own drive; re-plan it with a ledger for that drive, as the cloud stream does.
            ledgerFor: (driveId) => (driveId.startsWith('LAB-') ? new Ledger({ doc, table: TABLE, driveId }) : undefined),
            publish,
            onVerified: async (b) => console.log(`[receipt] would email the donor of ${b.id}: delivered to ${b.shelterId}`),
          });
          if (actions.length) console.log('[stream]', actions.join(' '));
        }
      }
    } catch (e) {
      console.error('[stream] poll failed', (e as Error).message);
    }
  }, 500);
}

// ---------------------------------------------------------------- HTTP
async function callerFrom(req: http.IncomingMessage): Promise<Caller> {
  const userId = String(req.headers['x-razai-user'] ?? '');
  const profile = userId ? await ledger.getProfile(userId) : undefined;
  if (!profile) throw Object.assign(new Error('Pick a demo user first'), { status: 401 });
  return { userId: profile.userId, role: profile.role, name: profile.name, shelterId: profile.shelterId };
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 100_000) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('Body is not JSON'));
      }
    });
  });
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://local');
  try {
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(': connected\n\n');
      listeners.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
      req.on('close', () => {
        clearInterval(ping);
        listeners.delete(res);
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/local/users') {
      const snap = await ledger.snapshot();
      const { demoProfiles } = await import('@razai/core');
      return send(res, 200, { users: demoProfiles(), shelters: snap.shelters.map((s) => ({ id: s.id, name: s.name })), mode: 'local', seededWeather: SEEDED_WEATHER });
    }
    // The donor page: no sign-in, same as the public lookup function in the cloud.
    // ?report=night is the night report, as the cloud function answers it.
    if (req.method === 'GET' && url.pathname === '/api/track') {
      if (url.searchParams.get('report') === 'night') {
        const { buildNightReport } = await import('@razai/core');
        return send(res, 200, { ok: true, result: await buildNightReport(ledger, forecasts) });
      }
      return send(res, 200, { ok: true, result: await service.trackDonation({ code: url.searchParams.get('code') ?? '' }) });
    }
    // The public lab: no sign-in, same as the lab function in the cloud, but labelled as a local run.
    if (req.method === 'POST' && url.pathname === '/api/lab') {
      await labGate(doc, TABLE);
      const result = await runLab({ doc, table: TABLE, ranOn: 'local', streamWaitMs: 8_000, volunteers: Number(url.searchParams.get('volunteers') ?? 250) }).finally(() =>
        labDone(doc, TABLE, { gapSeconds: 2 }).catch(() => undefined),
      );
      console.log(`lab ${result.runId} ${result.ms} ms, re-route ${result.reroute.via} after ${result.reroute.heardAfterMs} ms`);
      return send(res, 200, { ok: true, result });
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const op = url.pathname.slice('/api/'.length);
      const caller = await callerFrom(req);
      const input = await readBody(req);
      const t0 = performance.now();
      const result = await service.call(op, input, caller);
      console.log(`${op} by ${caller.userId} ${Math.round(performance.now() - t0)} ms`);
      return send(res, 200, { ok: true, result });
    }
    if (req.method === 'POST' && url.pathname === '/local/reset') {
      await resetAndSeed();
      await publish({ driveId: ledger.driveId, kind: 'reset', at: new Date().toISOString() });
      return send(res, 200, { ok: true });
    }
    send(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'No such route' } });
  } catch (e) {
    const status = (e as { status?: number }).status ?? 400;
    const err = toClientError(e);
    if (err.code === 'INTERNAL' && status !== 401) console.error(e);
    send(res, status, { ok: false, error: status === 401 ? { code: 'UNAUTHENTICATED', message: (e as Error).message } : err });
  }
});

async function tableExists() {
  try {
    await client.send(new DescribeTableCommand({ TableName: TABLE }));
    return true;
  } catch (e) {
    if (e instanceof ResourceNotFoundException) return false;
    throw e;
  }
}

async function resetAndSeed() {
  const { dropTable } = await import('@razai/core');
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  await dropTable(client, TABLE);
  await createTable(client, TABLE);
  streamStale = true;
  const { bundles } = await seedDemo(ledger);
  console.log(`Seeded demo drive: ${bundles} bundles (all marked as demo data)`);
}

async function main() {
  if (!(await tableExists()) || process.argv.includes('--reset')) await resetAndSeed();
  await pollStream();
  // Safety net for holds, in case a timer was lost (EventBridge Scheduler plays this role in AWS).
  setInterval(async () => {
    const n = await ledger.sweepExpiredHolds().catch(() => 0);
    if (n) await publish({ driveId: ledger.driveId, kind: 'holdExpired', at: new Date().toISOString() });
  }, 60_000);
  server.listen(PORT, () => console.log(`Razai local API on http://localhost:${PORT} (table ${TABLE}, weather: ${SEEDED_WEATHER ? 'seeded' : 'Open-Meteo'})`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
