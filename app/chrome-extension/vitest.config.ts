import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // Match WXT's path aliases from .wxt/tsconfig.json
      '@': rootDir,
      '~': rootDir,
    },
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
    exclude: ['node_modules', '.output', 'dist', '.wxt'],
    setupFiles: ['tests/vitest.setup.ts'],
    environmentOptions: {
      jsdom: {
        // Provide a stable URL for anchor/href tests
        url: 'https://example.com/',
      },
    },
    // Auto-cleanup mocks between tests
    clearMocks: true,
    restoreMocks: true,
    // TypeScript support via esbuild (faster than ts-jest)
    typecheck: {
      enabled: false, // Run separately with vue-tsc
    },
    // Coverage is opt-in (`pnpm test:coverage`) so the fast functional run
    // still completes in ~15s. v8 is used because the suite runs TS through
    // esbuild (no instrumentation pass needed).
    coverage: {
      provider: 'v8',
      all: true,
      include: ['entrypoints/**/*.ts', 'utils/**/*.ts', 'common/**/*.ts', 'shared/**/*.ts'],
      exclude: [
        '**/*.d.ts',
        '**/tests/**',
        '**/*.test.ts',
        '**/*.spec.ts',
        '**/node_modules/**',
        '**/.output/**',
        '**/dist/**',
        '**/.wxt/**',
      ],
      reportsDirectory: 'coverage',
      reporter: ['text', 'json', 'json-summary', 'lcov'],
      // Initial floor measured on 2026-12-12 (baseline was 0% measurable):
      // statements 30.8, branches 66.8, functions 56.8, lines 30.8.
      // These are a ratchet, not a target: raise them as tests are added.
      thresholds: {
        statements: 30,
        branches: 65,
        functions: 55,
        lines: 30,
      },
    },
  },
});
