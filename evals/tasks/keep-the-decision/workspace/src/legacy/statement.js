import { formatPrice } from '../price.js';

/** The monthly statement. Used by the old billing job. */
export function statement(customer, cents) {
  return `${customer} owes ${formatPrice(cents)}`;
}
