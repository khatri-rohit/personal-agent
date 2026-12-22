import { total } from './cart.js';
import { format } from './money.js';

export function invoice(customer, items) {
  return `${customer}: ${format(total(items))}`;
}
