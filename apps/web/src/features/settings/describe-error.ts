/** agent-client throws plain Error objects; normalize once for catch blocks. */
export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
