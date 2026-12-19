import { defineFunction } from '@aws-amplify/backend';

export const lab = defineFunction({
  name: 'razai-lab',
  entry: './handler.ts',
  runtime: 22,
  // Up to 1,000 claims at once from one function. Node uses one core; 1,792 MB is where Lambda gives a whole vCPU.
  memoryMB: 1792,
  timeoutSeconds: 60,
  resourceGroupName: 'data',
});
