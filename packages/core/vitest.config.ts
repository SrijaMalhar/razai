import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Each file gets its own table, so files can run in parallel against one DynamoDB Local.
    fileParallelism: true,
  },
});
