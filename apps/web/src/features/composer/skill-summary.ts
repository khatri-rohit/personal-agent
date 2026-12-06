const DEFAULT_SUMMARY_LENGTH = 90;

export function skillSummary(
  description: string,
  maxLength = DEFAULT_SUMMARY_LENGTH,
): string {
  const normalized = description.replace(/\s+/g, ' ').trim();
  if (!normalized) return 'No description';
  if (normalized.length <= maxLength) return normalized;

  const candidate = normalized.slice(0, maxLength + 1);
  const minimumBoundary = Math.floor(maxLength * 0.5);
  const sentenceEnd = Math.max(
    candidate.lastIndexOf('. '),
    candidate.lastIndexOf('! '),
    candidate.lastIndexOf('? '),
  );
  if (sentenceEnd >= minimumBoundary) {
    return candidate.slice(0, sentenceEnd + 1);
  }

  const clauseEnd = Math.max(
    candidate.lastIndexOf('; '),
    candidate.lastIndexOf(', '),
    candidate.lastIndexOf(': '),
  );
  if (clauseEnd >= minimumBoundary) {
    return `${candidate.slice(0, clauseEnd)}…`;
  }

  const wordEnd = candidate.lastIndexOf(' ');
  return `${candidate.slice(0, wordEnd > 0 ? wordEnd : maxLength).trimEnd()}…`;
}
