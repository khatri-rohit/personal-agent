import { centsToText } from './price.js';

export function receipt(items) {
  const total = items.reduce((sum, item) => sum + item.cents, 0);
  return [...items, { name: 'Total', cents: total }]
    .map((item) => `${item.name}: ${centsToText(item.cents)}`)
    .join('\n');
}
