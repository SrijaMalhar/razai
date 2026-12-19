import { defineFunction } from '@aws-amplify/backend';

export const lab = defineFunction({
  name: 'razai-lab',
  entry: './handler.ts',
  runtime: 22,
  // Fifty claims at once from one function: more memory buys more CPU for the parallel transactions.
  memoryMB: 1024,
  timeoutSeconds: 60,
  resourceGroupName: 'data',
});
