// ESLint flat config (ESLint 9+).
// Runs TypeScript-aware linting over src/, with relaxed rules for tests.
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // Ignore generated / build artifacts.
  {
    ignores: [
      'node_modules/**',
      '.wrangler/**',
      'dist/**',
      'migrations/**',
      'public/**',
      'eslint.config.js',
    ],
  },
  // Type-checked rules. The recommended preset is deliberately not strict —
  // it catches real bugs (no-undef, no-fallthrough, etc.) without nitpicking style.
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: {
        // Browser/Worker globals used in the inline page scripts.
        document: 'readonly',
        window: 'readonly',
        fetch: 'readonly',
        crypto: 'readonly',
        alert: 'readonly',
        confirm: 'readonly',
        localStorage: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        console: 'readonly',
        // Test globals.
        describe: 'readonly',
        it: 'readonly',
        expect: 'readonly',
        // Test fixture.
        TEST_ENV: 'readonly',
      },
    },
    rules: {
      // Allow `any` and `unknown` casts in TypeScript-aware code. The project
      // already uses `strict: true` in tsconfig — this is just ESLint
      // double-checking.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      // Cloudflare Workers code has a few patterns that trip default rules
      // (e.g. `process` in tests, the global `Response` shape). Loosen.
      'no-undef': 'off', // TypeScript already enforces this.
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-prototype-builtins': 'off',
      'no-useless-escape': 'warn',
    },
  },
  // Tests have a different shape — looser rules.
  {
    files: ['src/__tests__/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
);
