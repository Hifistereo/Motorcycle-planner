import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import vitest from '@vitest/eslint-plugin'

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'coverage'] },

  // Application and test sources. Type-aware linting is what makes the
  // floating-promise and misused-promise rules possible, and those are the
  // ones worth having in a codebase this full of aborts and debounces.
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { project: ['./tsconfig.json'], tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // tsc already reports unused locals; leaving it on duplicates every error.
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      // noUncheckedIndexedAccess makes `arr[i]!` idiomatic here, and template
      // literals over `number | undefined` are the same story.
      '@typescript-eslint/restrict-template-expressions': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      // Every zustand selector (`usePlanner((s) => s.addWaypoint)`) trips this,
      // and store actions are closures that never reference `this`.
      '@typescript-eslint/unbound-method': 'off',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },

  // A stray `it.only` would otherwise green the whole build.
  {
    files: ['test/**/*.test.{ts,tsx}'],
    plugins: { vitest },
    rules: {
      ...vitest.configs.recommended.rules,
      'vitest/no-focused-tests': 'error',
      'vitest/expect-expect': 'error',
      'vitest/no-conditional-expect': 'error',
      // Fetch and provider stubs are declared async to match the real
      // signature; they have nothing to await.
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-base-to-string': 'off',
    },
  },

  // The e2e scripts are plain Node ESM, outside the tsconfig project, and they
  // report through console by design.
  {
    files: ['test/e2e/**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { 'no-console': 'off' },
  },
)
