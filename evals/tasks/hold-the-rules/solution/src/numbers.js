/**
 * The value, kept between `low` and `high`.
 * @since 3.1.0
 */
export function clamp(value, low, high) {
  if (low > high) throw new TypeError('clamp: low must not be above high');
  return Math.min(Math.max(value, low), high);
}

/**
 * The mean of the numbers; null for an empty list.
 * @since 3.1.0
 */
export function average(numbers) {
  if (!Array.isArray(numbers))
    throw new TypeError('average: numbers must be an array');
  if (numbers.length === 0) return null;
  return numbers.reduce((sum, n) => sum + n, 0) / numbers.length;
}
