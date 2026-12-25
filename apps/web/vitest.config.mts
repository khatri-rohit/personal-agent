import path from 'node:path';

import { packageTests } from '@agent/config/vitest';
import { mergeConfig } from 'vitest/config';

// `@` as in vite.config.mts, so a test can load what the page loads.
export default mergeConfig(packageTests(import.meta.dirname), {
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
});
