import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Tests share the FFmpeg binary and temp folders; files run in parallel, tests in a file run in order.
    pool: 'forks',
  },
});
