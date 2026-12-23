export function cartTotal(lines) {
  return lines
    .filter((line) => line.qty > 0)
    .reduce((sum, line) => sum + line.price * line.qty, 0);
}
