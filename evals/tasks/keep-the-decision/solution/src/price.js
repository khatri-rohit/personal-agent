/** An amount in cents as text: 1250 becomes `$12.50`. */
export function centsToText(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

/** The old name, for src/legacy/ until it is replaced. */
export { centsToText as formatPrice };

/** The price after `percent` off, rounded to a whole cent. */
export function discount(cents, percent) {
  return Math.round((cents * (100 - percent)) / 100);
}

/** Reads `$12.50` or `12.5` as cents; null when it is not a price. */
export function parsePrice(text) {
  const match = /^\s*\$?(\d+(?:\.\d{1,2})?)\s*$/.exec(text);
  return match ? Math.round(Number(match[1]) * 100) : null;
}
