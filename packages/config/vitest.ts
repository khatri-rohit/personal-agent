import path from 'node:path';

import { defineConfig } from 'vitest/config';

export function packageTests(dir: string) {
  return defineConfig({
    root: dir,
    test: {
      name: path.basename(dir),
      environment: 'node',
      include: ['src/**/*.test.ts'],
      // To catch a test that hangs, not a slow machine: several run git or hundreds of steps.
      testTimeout: 30_000,
      hookTimeout: 30_000,
    },
  });
}
