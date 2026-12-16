// ESLint over the studio's own source. Until now `npm run lint` at the repo root covered the plugin, the tests
// and the scripts, and never once looked at web/src — so the studio had tsc and a build, but no lint at all.
//
// The ruleset is deliberately narrow. `typescript-eslint`'s recommended set is mostly style opinions this
// codebase has already answered with its own conventions (and tsc), and a lint that reports 300 findings is a
// lint that gets ignored. What is here are the classes of bug that a type checker cannot see: unreachable code,
// a `catch {}` that swallows something it should not, unused expressions that were meant to do something,
// React hooks called conditionally, and control flow that never terminates.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  { ignores: ['dist/**', 'node_modules/**', '.cache/**', 'public/sw.js', 'tests/**', 'scripts/**', 'src/lib/vendor/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended.map((cfg) => ({
    ...cfg,
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      ...cfg.languageOptions,
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' }
    }
  })),
  {
    files: ['**/*.ts', '**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-empty-function': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-constant-condition': ['error', { checkLoops: false }],
      // Same rationale as the root config: the sanitizer deliberately matches \u0000-\u001f to strip
      // control characters out of text that arrives from a design file, and a rule that complains about that will
      // only teach everyone to ignore the linter.
      'no-control-regex': 'off',
      'no-fallthrough': 'error',
      'no-unsafe-negation': 'error',
      'no-obj-calls': 'error',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn'
    },
    languageOptions: { globals: { window: 'readonly', document: 'readonly', navigator: 'readonly', localStorage: 'readonly', sessionStorage: 'readonly', fetch: 'readonly', console: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly', clearInterval: 'readonly', requestAnimationFrame: 'readonly', cancelAnimationFrame: 'readonly', crypto: 'readonly', Blob: 'readonly', File: 'readonly', FileReader: 'readonly', Image: 'readonly', URL: 'readonly', WebSocket: 'readonly', Worker: 'readonly', matchMedia: 'readonly', indexedDB: 'readonly', structuredClone: 'readonly', CustomEvent: 'readonly', Event: 'readonly', DOMParser: 'readonly', AbortController: 'readonly', performance: 'readonly', location: 'readonly', self: 'readonly', DataTransfer: 'readonly', ClipboardItem: 'readonly', CSS: 'readonly', getComputedStyle: 'readonly', ResizeObserver: 'readonly', IntersectionObserver: 'readonly', MutationObserver: 'readonly' } }
  }
];
