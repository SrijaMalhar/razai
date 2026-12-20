import { defineFunction } from '@aws-amplify/backend';

export const judge = defineFunction({
  name: 'razai-judge',
  entry: './handler.ts',
  runtime: 22,
  memoryMB: 256,
  timeoutSeconds: 15,
  resourceGroupName: 'data',
});
