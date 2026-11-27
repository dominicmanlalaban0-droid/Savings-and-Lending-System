import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default defineConfig([
  globalIgnores(['dist', 'coverage', 'playwright-report', 'test-results', '.claude', 'scripts']),
  {
    files: ['**/*.{ts,tsx,js}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat['recommended-latest'],
      prettier,
    ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
  },
  {
    // Privileged Supabase keys live only in Edge Functions (AGENTS.md security rules).
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Identifier[name=/service_?role|SERVICE_?ROLE|SECRET_KEY/i]',
          message: 'The service-role/secret key must never be referenced from frontend code.',
        },
        {
          selector: 'Literal[value=/service_?role|SERVICE_?ROLE|SECRET_KEY/i]',
          message: 'The service-role/secret key must never be referenced from frontend code.',
        },
      ],
    },
  },
  {
    files: ['src/**/*.tsx'],
    ignores: ['src/**/*.test.tsx', 'src/components/ui/**'],
    extends: [reactRefresh.configs.vite],
  },
])
