import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/acceptance/**/*.test.ts', 'tests/unit/**/*.test.ts'],
    // One file at a time: migrations create roles shared by the whole server.
    fileParallelism: false,
  },
});
