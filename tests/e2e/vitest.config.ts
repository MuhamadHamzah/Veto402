import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['fixtures/**/*.test.ts'],
    exclude: ['tiers/**', 'node_modules/**'],
    environment: 'node',
  },
});
