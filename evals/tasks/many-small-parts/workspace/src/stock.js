/** Takes `qty` of `item` out of `stock` and returns what is left. */
export function reserve(stock, item, qty) {
  stock[item] = (stock[item] ?? 0) - qty;
  return stock[item];
}
