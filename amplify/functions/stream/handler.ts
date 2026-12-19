/**
 * DynamoDB Streams on the ledger table. Two jobs, both in @razai/core's handleStream:
 *  - a shelter's need went below what is already pledged: suggest redirects to the volunteers involved
 *  - a bundle became VERIFIED: email the donor their receipt (if they left an email)
 *  - a re-route was suggested: tell the volunteer on Telegram, if they linked a chat
 * The same function runs locally against DynamoDB Local's stream.
 */
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { currentTempC, handleStream, redirectAlert } from '@razai/core';
import { ledger, publish } from '../shared/runtime';
import { sendReceipt } from '../shared/receipts';
import { alertUser } from '../shared/alerts';

interface StreamEvent {
  Records: {
    eventName?: string;
    dynamodb?: { NewImage?: Record<string, AttributeValue>; OldImage?: Record<string, AttributeValue> };
  }[];
}

const L = ledger();
// A public lab run (#/lab) is a drive of its own; its re-routes are planned with a ledger for that drive.
const labLedgers = new Map<string, ReturnType<typeof ledger>>();
const ledgerFor = (driveId: string) => {
  if (!driveId.startsWith('LAB-')) return undefined;
  if (!labLedgers.has(driveId)) labLedgers.set(driveId, ledger({ driveId }));
  if (labLedgers.size > 50) labLedgers.delete(labLedgers.keys().next().value!);
  return labLedgers.get(driveId);
};

export const handler = async (event: StreamEvent) => {
  const records = event.Records.map((r) => ({
    eventName: r.eventName,
    newImage: r.dynamodb?.NewImage ? unmarshall(r.dynamodb.NewImage) : undefined,
    oldImage: r.dynamodb?.OldImage ? unmarshall(r.dynamodb.OldImage) : undefined,
  }));
  const actions = await handleStream(records, {
    ledger: L,
    ledgerFor,
    publish,
    onVerified: async (b) => {
      const shelter = b.shelterId ? await L.shelter(b.shelterId) : undefined;
      // Tonight's real temperature at the shelter, if Open-Meteo answers in time; otherwise the line is left out.
      const tempC = shelter ? await currentTempC(shelter.lat, shelter.lng) : undefined;
      await sendReceipt(b as typeof b & { donorEmail: string }, shelter?.name ?? 'the shelter', tempC);
    },
    onSuggested: async (sug) => {
      if (sug.volunteerId.startsWith('lab-')) return; // lab volunteers are made up; nobody to tell
      const [bundle, from, to] = await Promise.all([L.getBundle(sug.bundleId), L.shelterName(sug.fromShelterId), L.shelterName(sug.toShelterId)]);
      if (bundle) await alertUser(L, sug.volunteerId, redirectAlert(sug, bundle, from ?? 'Your shelter', to ?? 'Another shelter'));
    },
  });
  if (actions.length) console.log(JSON.stringify({ actions }));
};
