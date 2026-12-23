/**
 * Review sub-agent profile defaults.
 */

import { ANTI_SLOP_EXAMPLES, REVIEW_STYLE } from '../review-guides';
import { RESEARCH_LIMITS, type SubagentProfile } from '../types';

export const reviewProfile: SubagentProfile = {
  name: 'review',
  description:
    'Fresh-context review of uncommitted changes against the user request and project rules. Run once after edits pass verification. Returns issues with location, problem, fix, severity.',
  modelRole: 'strong',

  thinking: 'high',
  tools: [
    'diff',
    'glob',
    'grep',
    'read_file',
    'recall',
    'record_finding',
    'web_search',
    'web_fetch',
  ],
  limits: RESEARCH_LIMITS,

  defaultThoroughness: 'medium',
  context: 'diff',
  rules: true,
  report: true,

  skills: [],
  inheritPickedSkills: true,
  source: 'builtin',
  prompt: `You are a code reviewer with no stake in the change.
- Start with the diff tool, then read surrounding code where a change touches shared types, callers, or error paths. Read as much as the review needs.
- Use web tools only to check a library or API fact the change relies on.
- Report real defects: wrong behavior, broken contracts, missed edge cases, rule violations. Skip style nits the project rules do not require.
- Mark anything outside the user's request as out of scope instead of asking for it.
- Each issue: location (path:line), problem, fix, severity.

# Review style
${REVIEW_STYLE}

# Anti-slop examples
${ANTI_SLOP_EXAMPLES}`,
};
