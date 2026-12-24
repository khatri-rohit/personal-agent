/** `456M`, `13.4M`, `820K`, `95`. */
export function formatTokens(tokens: number): string {
  const [size, unit] = tokens >= 999_500_000 ? [1e9, 'B'] : tokens >= 999_500 ? [1e6, 'M'] : tokens >= 1_000 ? [1e3, 'K'] : [1, ''];
  const value = tokens / size;
  return `${unit && value < 100 ? Number(value.toFixed(1)) : Math.round(value)}${unit}`;
}

/** Cents are enough, but a small cost must not read as free. */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return '< $0.01';
  return usd.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

/** `21 Dec`, or `week of 21 Dec`. `from` is a day of the server's calendar, so no time zone may move it. */
export function barLabel(from: string, barDays: 1 | 7): string {
  const [year, month, day] = from.split('-').map(Number) as [number, number, number];
  const text = new Date(year, month - 1, day).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return barDays === 1 ? text : `week of ${text}`;
}
