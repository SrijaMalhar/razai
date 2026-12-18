import { defineFunction } from '@aws-amplify/backend';

export const track = defineFunction({
  name: 'razai-track',
  entry: './handler.ts',
  runtime: 22,
  memoryMB: 256,
  timeoutSeconds: 20,
  resourceGroupName: 'data',
});
