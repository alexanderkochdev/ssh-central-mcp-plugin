import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      include: ['src/**/*.ts'],
      // No-Regression-Ratchet (Stand erster Feature-Lieferung); danach nur erhoehen.
      thresholds: {
        statements: 68,
        branches: 55,
        functions: 65,
        lines: 70,
      },
    },
  },
});
