import { packageConfig } from '../../eslint.config.mjs';

export default [
  ...packageConfig(import.meta.dirname),
  {
    files: ['**/*.{ts,tsx,js,jsx}'],
    rules: {
      // Optional calls like `onClose?.()` and `open && focus()` are normal here.
      '@typescript-eslint/no-unused-expressions': [
        'error',
        {
          allowShortCircuit: true,
          allowTernary: true,
          allowTaggedTemplates: true,
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { args: 'none', ignoreRestSiblings: true },
      ],
      '@typescript-eslint/no-useless-constructor': 'warn',
      '@typescript-eslint/no-use-before-define': [
        'warn',
        { functions: false, classes: false, variables: false, typedefs: false },
      ],
    },
  },
];
