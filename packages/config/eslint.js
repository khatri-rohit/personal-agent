import { readFileSync } from 'node:fs';
import path from 'node:path';

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * Which workspace packages each package may import. Dependencies point one
 * way: data ← client and engine ← service ← HTTP ← app. The chat UI and the
 * eval viewer never see the engine. A new package gets a line here.
 */
const MAY_IMPORT = {
  '@agent/agent-models': [],
  '@agent/agent-client': ['@agent/agent-models'],
  '@agent/agent-core': ['@agent/agent-models'],
  '@agent/agent-service': ['@agent/agent-models', '@agent/agent-core'],
  '@agent/agent-http': [
    '@agent/agent-models',
    '@agent/agent-core',
    '@agent/agent-service',
  ],
  '@agent/agent-eval': ['@agent/agent-models', '@agent/agent-client'],
  '@agent/web': ['@agent/agent-models', '@agent/agent-client'],
  '@agent/eval': ['@agent/agent-models', '@agent/agent-eval'],
  '@agent/agent': [
    '@agent/agent-models',
    '@agent/agent-client',
    '@agent/agent-core',
    '@agent/agent-service',
    '@agent/agent-http',
  ],
};

const SOURCE_FILES = ['**/*.{ts,tsx,cts,mts,js,jsx,cjs,mjs}'];

const base = tseslint.config(
  {
    ignores: [
      '**/dist',
      '**/dist-cli',
      '**/.next',
      '**/next-env.d.ts',
      '**/vite.config.*.timestamp*',
      '**/vitest.config.*.timestamp*',
      '**/test-output',
      '**/out-tsc',
    ],
  },
  {
    files: SOURCE_FILES,
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    linterOptions: { reportUnusedDisableDirectives: 'warn' },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-undef': 'off', // TypeScript checks it
      '@typescript-eslint/adjacent-overload-signatures': 'error',
      '@typescript-eslint/no-empty-function': 'error',
      '@typescript-eslint/no-empty-interface': 'error',
      '@typescript-eslint/no-inferrable-types': 'error',
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-non-null-assertion': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      // Imports: at the top of the file, one per module, types marked as types.
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { fixStyle: 'inline-type-imports' },
      ],
      'no-duplicate-imports': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message: 'Import at the top of the file.',
        },
      ],
    },
  },
);

/**
 * The ESLint config of the package in `dir`: the shared rules, and its line in
 * `MAY_IMPORT`. `layers` adds rules for folders inside it (see agent-core).
 * `turbo boundaries` checks the rest: undeclared packages, and paths that
 * leave the package.
 */
export function packageConfig(dir, { layers = [] } = {}) {
  const manifest = JSON.parse(
    readFileSync(path.join(dir, 'package.json'), 'utf8'),
  );
  const allowed = MAY_IMPORT[manifest.name];
  if (!allowed) throw new Error(`${manifest.name} has no line in MAY_IMPORT`);
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    if (dependency in MAY_IMPORT && !allowed.includes(dependency))
      throw new Error(`${manifest.name} may not depend on ${dependency}`);
  }

  const forbidden = Object.keys(MAY_IMPORT).filter(
    (name) => name !== manifest.name && !allowed.includes(name),
  );
  const outside = {
    regex: `^(${forbidden.join('|')})(/|$)`,
    message: `${manifest.name} may not import this package (see MAY_IMPORT in packages/config/eslint.js).`,
  };
  return [
    ...base,
    {
      files: ['src/**/*.{ts,tsx}'],
      rules: {
        'no-restricted-imports': ['error', { patterns: [outside] }],
      },
    },
    ...layers.map(({ files, ignores, patterns }) => ({
      files,
      ignores,
      rules: {
        'no-restricted-imports': [
          'error',
          { patterns: [outside, ...patterns] },
        ],
      },
    })),
  ];
}
