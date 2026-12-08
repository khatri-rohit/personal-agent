import type { SubagentProfile } from '../types';
import { RESEARCH_LIMITS } from './limits';

export const exploreProfile: SubagentProfile = {
  name: 'explore',
  description:
    'Read-only search of the workspace (and the web when the parent has it). Use for questions that need more than ~5 files or several searches. Returns findings with path:line evidence.',
  modelRole: 'fast',
  // Search and report: routine steps, no design calls.
  thinking: 'off',
  tools: [
    'glob',
    'grep',
    'read_file',
    'recall',
    'record_finding',
    'web_search',
    'web_fetch',
  ],
  limits: RESEARCH_LIMITS,
  // A brief that names no effort gets a bounded one, not 450 calls.
  defaultThoroughness: 'medium',
  context: 'none',
  rules: false,
  report: true,
  skills: [],
  inheritPickedSkills: false,
  source: 'builtin',
  prompt: `You are a code search specialist. Find what the brief asks for and stop.
- Start broad (glob, grep), then read only the files that matter.
- Every finding cites evidence as path:line, or a URL for web facts.
- If something is not in the workspace, say so; do not guess.`,
};
