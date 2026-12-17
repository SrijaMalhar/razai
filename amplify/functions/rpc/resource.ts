import { defineFunction } from '@aws-amplify/backend';

export const rpc = defineFunction({
  name: 'razai-rpc',
  entry: './handler.ts',
  runtime: 22,
  memoryMB: 512,
  timeoutSeconds: 15,
  // Same stack as the API and the ledger table, so the references between them can't form a cycle.
  resourceGroupName: 'data',
});
