/** An amount in cents as text: 1250 becomes `$12.50`. */
export function formatPrice(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}
