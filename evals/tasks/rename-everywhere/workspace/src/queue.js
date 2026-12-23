import { MAX_RETRY_DELAY_MS, MAX_RETRY } from './limits.js';

export function delays() {
  return Array.from({ length: MAX_RETRY }, (_, i) =>
    Math.min(MAX_RETRY_DELAY_MS, 1_000 * 2 ** i),
  );
}
