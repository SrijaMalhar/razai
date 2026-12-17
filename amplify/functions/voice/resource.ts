import { defineFunction } from '@aws-amplify/backend';

export const voice = defineFunction({
  name: 'razai-voice',
  entry: './handler.ts',
  runtime: 22,
  memoryMB: 1024,
  // Transcribe batch jobs for a 10-second note usually finish in 10-25 s.
  timeoutSeconds: 120,
  resourceGroupName: 'data',
  environment: {
    BEDROCK_MODEL_ID: 'global.amazon.nova-2-lite-v1:0',
    TRANSCRIBE_LANGUAGE: 'hi-IN',
  },
});
