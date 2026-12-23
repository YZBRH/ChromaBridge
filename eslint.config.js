import globals from 'globals';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier';

export default tseslint.config(
  // Global ignores first - these apply to all configurations
  {
    ignores: [
      'node_modules/',
      'dist/',
      '**/dist/',
      'dist-standalone/',
      '**/dist-standalone/',
      '.output/',
      '**/.output/',
      '.wxt/',
      '**/.wxt/',
      '.release-staging/',
      'delivery/',
      'tmp/',
      'coverage/',
      // Generated release/bridge bundles are minified build output.
      'releases/**/*.mjs',
      'app/native-server/dist-standalone/',
      'app/chrome-extension/public/bridge/',
      // Vendored third-party assets (hook scripts, Wappalyzer DB, UA presets)
      // are used verbatim and are not held to this project's lint rules.
      'app/chrome-extension/public/toolkit/',
      'app/chrome-extension/public/userscripts/antidebug/scripts/',
      'logs/',
      '*.log',
      '.cache/',
      '.temp/',
      '.idea/',
      '.DS_Store',
      'Thumbs.db',
      '*.zip',
      '*.tar.gz',
      'stats.html',
      'stats-*.json',
      'pnpm-lock.yaml',
      '**/workers/**',
      'app/**/workers/**',
      'packages/**/workers/**',
      'test-inject-script.js',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,
  // Browser-runtime assets under public/ (e.g. the AntiDebug panel prelude)
  // execute in the page, not in Node.
  {
    files: ['app/chrome-extension/public/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  // Global rule adjustments
  {
    // Allow intentionally empty catch blocks (common in extension code),
    // while keeping other empty blocks reported.
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: ['app/**/*.{js,jsx,ts,tsx}', 'packages/**/*.{js,jsx,ts,tsx}'],
    ignores: ['**/workers/**'], // Additional ignores for this specific config
    languageOptions: {
      ecmaVersion: 2021,
      sourceType: 'module',
      parser: tseslint.parser,
      globals: {
        ...globals.node,
        ...globals.es2021,
      },
    },

    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          // Catch bindings are frequently unused on purpose (best-effort cleanup).
          caughtErrors: 'none',
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  // Type-aware rules for TypeScript sources (shared + native bridge).
  // Tests are excluded from tsconfig.json, so they are checked without type info.
  {
    files: ['app/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}'],
    ignores: ['**/workers/**', '**/*.test.ts', '**/*.spec.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'warn',
    },
  },
  // In-page injected helpers execute in the page's browser context.
  {
    files: ['app/chrome-extension/inject-scripts/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
        chrome: 'readonly',
      },
    },
  },
  // Node-side build/release scripts (top-level await is allowed by the parser's
  // default ecmaVersion; only the Node globals need declaring here).
  {
    files: ['scripts/**/*.{js,mjs}'],
    languageOptions: {
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
  },
  eslintConfigPrettier,
);
