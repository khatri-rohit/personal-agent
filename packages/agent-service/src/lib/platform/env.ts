/** A positive number from an environment variable, or `fallback`. */
export function positiveNumber(
  raw: string | undefined,
  fallback: number,
): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
