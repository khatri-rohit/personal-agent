/**
 * Line endings of a human-written text file (AGENTS.md, SKILL.md, a rule,
 * an agent profile, memory) as the prompt sees them: `\n` only. A Windows
 * checkout with core.autocrlf writes CRLF, and the prompt must be the same
 * bytes on every OS.
 */
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}
