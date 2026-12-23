In src/stats.js the sum of an empty list is 0 and `values.length` is 0, so it is a division by zero: 0 / 0 is NaN. Smallest change: `return values.length ? sum(values) / values.length : 0;`
