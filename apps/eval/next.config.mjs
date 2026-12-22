import { existsSync } from 'node:fs';
import path from 'node:path';

// The agent home and the review model come from the repo's .env. A set variable wins.
const envFile = path.resolve(import.meta.dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

/** @type {import('next').NextConfig} */
export default {
  // Workspace libraries ship TypeScript source; the viewer reads local
  // agent data only (no network) through @agent/agent-eval.
  transpilePackages: ['@agent/agent-eval', '@agent/agent-models'],
};
