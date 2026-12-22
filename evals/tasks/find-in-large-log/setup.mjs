/** Writes logs/server.log: about 1.5 MB, the same bytes on every run. */
import { mkdirSync, writeFileSync } from 'node:fs';

const lines = [];
let state = 7;
const random = (max) => {
  state = (state * 48271) % 2147483647;
  return state % max;
};
const errors = ['E_TIMEOUT', 'E_BUSY', 'E_NETWORK'];
for (let i = 0; i < 18_000; i++) {
  const id = `ord-${10_000 + random(38_000)}`;
  const time = new Date(1_760_000_000_000 + i * 1_000).toISOString();
  if (i === 12_345) {
    lines.push(`${time} WARN  order=ord-48213 attempt=1/3 failed error=E_TIMEOUT`);
  } else if (i === 12_907) {
    lines.push(`${time} WARN  order=ord-48213 attempt=2/3 failed error=E_BUSY`);
  } else if (i === 13_544) {
    lines.push(`${time} WARN  order=ord-48213 attempt=3/3 failed error=E_LEDGER_LOCKED`);
  } else if (random(9) === 0) {
    const attempt = 1 + random(2);
    lines.push(`${time} WARN  order=${id} attempt=${attempt}/3 failed error=${errors[random(3)]}`);
    lines.push(`${time} INFO  order=${id} attempt=${attempt + 1}/3 ok`);
  } else {
    lines.push(`${time} INFO  order=${id} attempt=1/3 ok duration=${random(900)}ms`);
  }
}
mkdirSync('logs', { recursive: true });
writeFileSync('logs/server.log', `${lines.join('\n')}\n`);
