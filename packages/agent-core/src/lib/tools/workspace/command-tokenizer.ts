/**
 * Pure cmd/sh-aware tokenizer for the spawn decision table
 * (command-policy.ts). Splits a command line into segments — one command
 * each — and each segment into tokens with quotes removed, so rules
 * evaluate against structure, not spelling: quoting and casing cannot
 * bypass them. Returns null when the line cannot be tokenized (an
 * unbalanced quote): the caller fails safe to ask, never silently allows.
 */

/** One command between operators. */
export type CommandSegment = {
  /** Tokens with quotes removed, case as written. */
  tokens: string[];
};

export type TokenizedCommand = {
  segments: CommandSegment[];
};

export function tokenizeCommand(command: string): TokenizedCommand | null {
  const segments: CommandSegment[] = [];
  let tokens: string[] = [];
  let token = '';
  let quote: '"' | "'" | null = null;

  const pushToken = () => {
    if (token) tokens.push(token);
    token = '';
  };
  const pushSegment = () => {
    pushToken();
    if (tokens.length > 0) segments.push({ tokens });
    tokens = [];
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else token += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    // Operators end one command and start another. `&` right after `>` is a
    // redirect merge (`2>&1`), not a separator.
    if ((ch === '&' || ch === '|') && command[i + 1] === ch) {
      pushSegment();
      i++;
      continue;
    }
    if (ch === '&' && command[i - 1] === '>') {
      token += ch;
      continue;
    }
    if (ch === '&' || ch === '|' || ch === ';' || ch === '\n') {
      pushSegment();
      continue;
    }
    if (ch === '\r') continue;
    // Redirection is its own token, so the target stays a plain path token.
    if (ch === '>' || ch === '<') {
      pushToken();
      if (command[i + 1] === ch) {
        token = ch + ch;
        i++;
      } else {
        token = ch;
      }
      pushToken();
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      pushToken();
      continue;
    }
    token += ch;
  }
  if (quote) return null;
  pushSegment();
  return segments.length > 0 ? { segments } : null;
}
