import { defineFunction } from '@aws-amplify/backend';

export const expire = defineFunction({
  name: 'razai-expire',
  entry: './handler.ts',
  runtime: 22,
  memoryMB: 256,
  timeoutSeconds: 30,
  // Safety net: per-hold timers come from EventBridge Scheduler; this sweep catches any that were missed.
  schedule: 'every 5m',
  resourceGroupName: 'data',
});
