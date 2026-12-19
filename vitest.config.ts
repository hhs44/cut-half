import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['core/**/*.test.ts', 'render/**/*.test.ts', 'platform/**/*.test.ts'],
    environment: 'node',
    reporters: ['default'],
  },
});
