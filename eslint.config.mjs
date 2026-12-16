import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**', '**/.turbo/**', 'vendor/**', '*.zip'],
  },
  {
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    // Statische Plugin-Seite: klassische Skripte im Browser-Kontext.
    files: ['ui/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,mts,cts}'],
    rules: {
      // tsc (noUnusedLocals/noUnusedParameters) faengt diese bereits ab - hier deaktivieren,
      // um Doppel-Warnungen zu vermeiden.
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
  prettier,
);
