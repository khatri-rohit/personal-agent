/** Takes `qty` of `item` out of `stock` and returns what is left. */
export function reserve(stock, item, qty) {
  const left = (stock[item] ?? 0) - qty;
  if (left < 0) throw new RangeError(`Not enough ${item} in stock`);
  stock[item] = left;
  return left;
}
