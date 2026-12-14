/**
 * Advisor sub-agent profile defaults.
 */

import type { SubagentProfile } from '../types';

export const advisorProfile: SubagentProfile = {
  name: 'advisor',
  description:
    'Second opinion from a stronger model that sees this whole conversation. Use when stuck (same failure twice) or before a risky design choice. Ask one specific question.',
  modelRole: 'strong',
  thinking: 'max',
  tools: [],
  limits: {
    maxIterations: 2,
    maxToolCalls: 0,
    maxWallMs: 3 * 60_000,
    maxPromptTokens: 600_000,
  },
  context: 'fork',
  rules: false,
  report: false,
  skills: [],
  inheritPickedSkills: false,
  source: 'builtin',
  prompt: '',
};
