import { defineFunction } from '@aws-amplify/backend';

export const telegram = defineFunction({
  name: 'razai-telegram',
  entry: './handler.ts',
  runtime: 22,
  memoryMB: 512,
  timeoutSeconds: 20,
  resourceGroupName: 'data',
});
