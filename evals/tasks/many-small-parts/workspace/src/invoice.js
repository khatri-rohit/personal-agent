export function invoiceTotal(lines) {
  const net = lines.reduce((sum, line) => sum + line.price * line.qty, 0);
  return net * 1.2;
}
