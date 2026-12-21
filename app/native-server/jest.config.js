module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.ts', '**/?(*.)+(spec|test).ts'],
  // The source uses NodeNext-style `./module.js` specifiers while Jest runs the
  // .ts sources directly; map them back so relative imports resolve.
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  // Coverage is opt-in: `jest --coverage` (or `pnpm test:coverage`). A plain
  // `jest` run reports pass/fail without failing on coverage thresholds.
  collectCoverage: false,
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts', '!src/scripts/**/*'],
  coverageDirectory: 'coverage',
  // Coverage reports are opt-in (`--coverage` / `pnpm test:coverage`). The
  // thresholds are a ratchet measured on 2026-12-12: statements 56.0,
  // branches 40.8, functions 59.5, lines 58.1. Keep them just below the
  // current baseline so regressions fail without blocking on a distant 80%.
  coverageThreshold: {
    global: {
      branches: 40,
      functions: 58,
      lines: 57,
      statements: 55,
    },
  },
};
