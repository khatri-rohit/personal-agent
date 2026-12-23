/** Money is whole cents. */
export function toCents(amount) {
  return Math.round(amount * 100);
}

export function format(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}
