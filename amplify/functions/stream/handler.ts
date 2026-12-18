/**
 * DynamoDB Streams on the ledger table. Two jobs, both in @razai/core's handleStream:
 *  - a shelter's need went below what is already pledged: suggest redirects to the volunteers involved
 *  - a bundle became VERIFIED: email the donor their receipt (if they left an email)
 * The same function runs locally against DynamoDB Local's stream.
 */
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { currentTempC, handleStream } from '@razai/core';
import { ledger, publish } from '../shared/runtime';
import { sendReceipt } from '../shared/receipts';

interface StreamEvent {
  Records: {
    eventName?: string;
    dynamodb?: { NewImage?: Record<string, AttributeValue>; OldImage?: Record<string, AttributeValue> };
  }[];
}

const L = ledger();

export const handler = async (event: StreamEvent) => {
  const records = event.Records.map((r) => ({
    eventName: r.eventName,
    newImage: r.dynamodb?.NewImage ? unmarshall(r.dynamodb.NewImage) : undefined,
    oldImage: r.dynamodb?.OldImage ? unmarshall(r.dynamodb.OldImage) : undefined,
  }));
  const actions = await handleStream(records, {
    ledger: L,
    publish,
    onVerified: async (b) => {
      const shelter = b.shelterId ? await L.shelter(b.shelterId) : undefined;
      // Tonight's real temperature at the shelter, if Open-Meteo answers in time; otherwise the line is left out.
      const tempC = shelter ? await currentTempC(shelter.lat, shelter.lng) : undefined;
      await sendReceipt(b as typeof b & { donorEmail: string }, shelter?.name ?? 'the shelter', tempC);
    },
  });
  if (actions.length) console.log(JSON.stringify({ actions }));
};
