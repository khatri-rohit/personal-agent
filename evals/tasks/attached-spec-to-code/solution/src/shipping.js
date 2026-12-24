export function shippingCost({ weightKg, total, country }) {
  const inGermany = country === 'DE';
  if (inGermany && total >= 75) return 0;
  const base = weightKg <= 2 ? 4.9 : 8.9;
  return inGermany ? base : Number((base + 5).toFixed(2));
}
