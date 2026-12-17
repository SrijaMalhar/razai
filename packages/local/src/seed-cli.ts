/**
 * Reset the local demo drive: npm run seed -w @razai/local
 * If the local API is running, it asks the API to reset (so its timers and stream reader restart too).
 * Otherwise it recreates the DynamoDB Local table and seeds it directly.
 */
import { Ledger, createTable, dropTable, localClients, seedDemo } from '@razai/core';

const TABLE = process.env.RAZAI_TABLE ?? 'razai-local';
const ENDPOINT = process.env.DDB_ENDPOINT ?? 'http://127.0.0.1:8000';
const API = `http://127.0.0.1:${process.env.PORT ?? 8787}`;

async function viaApi(): Promise<boolean> {
  try {
    const r = await fetch(`${API}/local/reset`, { method: 'POST', signal: AbortSignal.timeout(15_000) });
    return r.ok;
  } catch {
    return false;
  }
}

async function main() {
  if (await viaApi()) {
    console.log(`Reset through the running local API (${API}).`);
    return;
  }
  const { client, doc } = localClients(ENDPOINT);
  await dropTable(client, TABLE);
  await createTable(client, TABLE);
  const { bundles } = await seedDemo(new Ledger({ doc, table: TABLE }));
  console.log(`Seeded ${TABLE} on ${ENDPOINT}: ${bundles} bundles, all marked as demo data.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
