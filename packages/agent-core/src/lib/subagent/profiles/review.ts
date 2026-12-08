import { ANTI_SLOP_EXAMPLES, REVIEW_STYLE } from '../review-guides';
import type { SubagentProfile } from '../types';
import { RESEARCH_LIMITS } from './limits';

export const reviewProfile: SubagentProfile = {
  name: 'review',
  description:
    'Fresh-context review of uncommitted changes against the user request and project rules. Run once after edits pass verification. Returns issues with location, problem, fix, severity.',
  modelRole: 'strong',
  // Finding real defects is the hard part, so it thinks above the default;
  // `high`, not `max` (project decision, 2026-11-14): the top level is
  // more prone to invented findings.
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
  // A brief that names no effort gets a bounded one, not 450 calls (a
  // live review ran 237 calls and 1.6M tokens on the ceiling).
  defaultThoroughness: 'medium',
  context: 'diff',
  rules: true,
  report: true,
  // Review style and anti-slop examples are part of the profile itself
  // (review-guides.ts), not catalog skills a user pack could replace.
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
