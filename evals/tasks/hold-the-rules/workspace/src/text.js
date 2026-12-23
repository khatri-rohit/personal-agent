/** The words of a text. */
export function words(text) {
  const trimmed = text.trim();
  return trimmed && trimmed.split(/\s+/);
}
