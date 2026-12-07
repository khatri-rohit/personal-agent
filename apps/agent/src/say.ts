/** A line for the person at the terminal. A server's `console.*` goes to its log file instead (terminal.ts). */
export function say(line: string): void {
  process.stdout.write(`${line}\n`);
}
