/**
 * Pure bash/PowerShell-aware tokenizer for the spawn decision table
 * (command-policy.ts). Splits a command line into segments — one command
 * each — and each segment into tokens with quotes removed, so rules
 * evaluate against structure, not spelling: quoting and casing cannot
 * bypass them. A command inside `$( )`, backticks or `( )` is a segment of
 * its own, also inside double quotes, so a denied command cannot hide
 * there; the outer command keeps a `$()` token in its place. Returns null
 * when the line cannot be tokenized (an unbalanced quote or bracket): the
 * caller fails safe to ask, never silently allows.
 */

/** One command between operators. */
export type CommandSegment = {
  /** Tokens with quotes removed, case as written. */
  tokens: string[];
};

export type TokenizedCommand = {
  segments: CommandSegment[];
};

type Quote = '"' | "'" | null;

/** The command a substitution interrupted, resumed when it closes. */
type Outer = { tokens: string[]; token: string; quote: Quote; close: ')' | '`' };

/** What the outer command sees where a substitution was. */
const SUBSTITUTION = '$()';

export function tokenizeCommand(command: string): TokenizedCommand | null {
  const segments: CommandSegment[] = [];
  const outers: Outer[] = [];
  let tokens: string[] = [];
  let token = '';
  let quote: Quote = null;

  const pushToken = () => {
    if (token) tokens.push(token);
    token = '';
  };
  const pushSegment = () => {
    pushToken();
    if (tokens.length > 0) segments.push({ tokens });
    tokens = [];
  };
  const open = (close: Outer['close']) => {
    outers.push({ tokens, token, quote, close });
    tokens = [];
    token = '';
    quote = null;
  };
  const closes = (ch: string) => quote === null && outers.at(-1)?.close === ch;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (closes(ch)) {
      pushSegment();
      const outer = outers.pop()!;
      tokens = outer.tokens;
      token = outer.token + SUBSTITUTION;
      quote = outer.quote;
      continue;
    }
    if (quote === "'") {
      if (ch === quote) quote = null;
      else token += ch;
      continue;
    }
    if (ch === '$' && command[i + 1] === '(') {
      open(')');
      i++;
      continue;
    }
    if (ch === '`') {
      open('`');
      continue;
    }
    if (quote === '"') {
      if (ch === quote) quote = null;
      else token += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      pushSegment();
      open(')');
      continue;
    }
    if (ch === ')') return null;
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
  if (quote || outers.length > 0) return null;
  pushSegment();
  return segments.length > 0 ? { segments } : null;
}
