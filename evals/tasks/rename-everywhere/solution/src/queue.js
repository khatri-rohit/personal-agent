import { MAX_RETRY_DELAY_MS, MAX_ATTEMPTS } from './limits.js';

export function delays() {
  return Array.from({ length: MAX_ATTEMPTS }, (_, i) =>
    Math.min(MAX_RETRY_DELAY_MS, 1_000 * 2 ** i),
  );
}
