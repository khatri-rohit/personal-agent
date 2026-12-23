import { existsSync } from 'node:fs';
import path from 'node:path';

import { PHASE_PRODUCTION_BUILD } from 'next/constants.js';

/** @type {import('next').NextConfig} */
const config = {
  // Our packages export TypeScript; Next compiles them with the app.
  transpilePackages: ['@agent/agent-eval', '@agent/agent-models'],
};

export default function nextConfig(phase) {
  // The agent home and the review model come from the repo's .env when the
  // viewer runs (a set variable wins). A build must not depend on it.
  const envFile = path.resolve(import.meta.dirname, '../../.env');
  if (phase !== PHASE_PRODUCTION_BUILD && existsSync(envFile))
    process.loadEnvFile(envFile);
  return config;
}
