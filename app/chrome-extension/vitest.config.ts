import { fileURLToPath } from 'node:url';

import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  // Vitest 2 ships Vite 5 types while WXT uses Vite 8; the plugin works at runtime.
  plugins: [vue() as never],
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
      include: [
        'entrypoints/**/*.ts',
        'entrypoints/**/*.vue',
        'utils/**/*.ts',
        'common/**/*.ts',
        'shared/**/*.ts',
      ],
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
      // Floor measured 2026-12-23 after including Vue SFCs (.vue) in coverage
      // and adding UI smoke tests: statements/lines 35.35, branches 67.03,
      // functions 61.91. These are a ratchet, not a target: raise them as tests
      // are added instead of lowering them.
      thresholds: {
        statements: 34,
        branches: 66,
        functions: 60,
        lines: 34,
      },
    },
  },
});
