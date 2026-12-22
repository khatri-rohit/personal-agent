import path from 'node:path';

import { defineConfig } from 'vitest/config';

/** The test settings of the package in `dir`. */
export function packageTests(dir: string) {
  return defineConfig({
    root: dir,
    test: {
      name: path.basename(dir),
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  });
}
