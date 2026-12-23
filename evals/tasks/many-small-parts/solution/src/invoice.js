export function invoiceTotal(lines, taxRate = 0.2) {
  const net = lines.reduce((sum, line) => sum + line.price * line.qty, 0);
  return net * (1 + taxRate);
}
