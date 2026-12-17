import { defineFunction } from '@aws-amplify/backend';

export const stream = defineFunction({
  name: 'razai-stream',
  entry: './handler.ts',
  runtime: 22,
  memoryMB: 512,
  timeoutSeconds: 60,
  resourceGroupName: 'data',
});
