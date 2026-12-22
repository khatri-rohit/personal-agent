import { formatPrice } from './price.js';

export function receipt(items) {
  return items
    .map((item) => `${item.name}: ${formatPrice(item.cents)}`)
    .join('\n');
}
