import { packageTests } from '@agent/config/vitest';

// No test may reach a real model.
process.env.OLLAMA_BASE_URL ??= 'http://127.0.0.1:11434';

export default packageTests(import.meta.dirname);
