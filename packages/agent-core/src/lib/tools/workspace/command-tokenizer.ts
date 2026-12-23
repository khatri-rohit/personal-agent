/**
 * Pure bash/PowerShell-aware tokenizer for the spawn decision table
 * (command-policy.ts). Splits a command line into segments, one command
 * each, and each segment into words with quotes removed and its redirects,
 * so rules evaluate against structure, not spelling: quoting and casing
 * cannot bypass them. A command inside `$( )`, backticks or `( )` is a
 * segment of its own, also inside double quotes, so a denied command cannot
 * hide there; the outer command keeps a `$()` token in its place. Returns
 * null when the line cannot be tokenized (an unbalanced quote or bracket, a
 * here-document that runs commands): the caller fails safe to ask, never
 * silently allows.
 */

export type Redirect = {
  op: '<' | '>' | '>>' | '<<' | '<<<';
  /** The file; for `<<` the end marker, for `<<<` the text. */
  target: string;
  /** The text of a here-document. */
  body?: string;
};

export type CommandSegment = {
  tokens: string[];
  redirects: Redirect[];
};

type TokenizedCommand = {
  segments: CommandSegment[];
};

type Quote = '"' | "'" | null;

type Scan = {
  tokens: string[];
  redirects: Redirect[];
  /** The redirect whose target is the next word. */
  awaiting: Redirect | null;
  token: string;
  quoted: boolean;
  quote: Quote;
};

const SUBSTITUTION = '$()';

const start = (): Scan => ({
  tokens: [],
  redirects: [],
  awaiting: null,
  token: '',
  quoted: false,
  quote: null,
});

type HereDocument = { redirect: Redirect; literal: boolean };

/** Reads the here-documents that begin at `from`; returns where they end, or null. */
function readHereDocuments(
  command: string,
  from: number,
  documents: HereDocument[],
): number | null {
  let at = from;
  for (const { redirect, literal } of documents) {
    const stripTabs = redirect.target.startsWith('-');
    const marker = stripTabs ? redirect.target.slice(1) : redirect.target;
    const body: string[] = [];
    for (;;) {
      if (at >= command.length) return null;
      const end = command.indexOf('\n', at);
      const raw = command.slice(at, end < 0 ? undefined : end);
      at = end < 0 ? command.length : end + 1;
      const line = raw.replace(/\r$/, '');
      if ((stripTabs ? line.replace(/^\t+/, '') : line) === marker) break;
      body.push(line);
    }
    redirect.target = marker;
    redirect.body = body.join('\n');
    if (!literal && /\$\(|`/.test(redirect.body)) return null;
  }
  return at;
}

export function tokenizeCommand(command: string): TokenizedCommand | null {
  const segments: CommandSegment[] = [];
  const outers: { scan: Scan; close: ')' | '`' }[] = [];
  let documents: HereDocument[] = [];
  let s = start();

  const pushToken = () => {
    if (!s.token) return;
    if (s.awaiting) {
      s.awaiting.target = s.token;
      if (s.awaiting.op === '<<')
        documents.push({ redirect: s.awaiting, literal: s.quoted });
      s.awaiting = null;
    } else {
      s.tokens.push(s.token);
    }
    s.token = '';
    s.quoted = false;
  };
  const pushSegment = () => {
    pushToken();
    const { tokens, redirects } = s;
    if (tokens.length > 0 || redirects.length > 0)
      segments.push({ tokens, redirects });
    s = start();
  };
  const open = (close: ')' | '`') => {
    outers.push({ scan: s, close });
    s = start();
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = command[i + 1];
    if (s.quote === null && outers.at(-1)?.close === ch) {
      pushSegment();
      s = outers.pop()!.scan;
      s.token += SUBSTITUTION;
      continue;
    }
    if (s.quote === "'") {
      if (ch === s.quote) s.quote = null;
      else s.token += ch;
      continue;
    }
    if (ch === '$' && next === '(') {
      open(')');
      i++;
      continue;
    }
    if (ch === '`') {
      open('`');
      continue;
    }
    if (s.quote === '"') {
      if (ch === s.quote) s.quote = null;
      else s.token += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      s.quote = ch;
      s.quoted = true;
      continue;
    }
    if (ch === '(') {
      pushSegment();
      open(')');
      continue;
    }
    if (ch === ')') return null;

    if ((ch === '&' || ch === '|') && next === ch) {
      pushSegment();
      i++;
      continue;
    }
    if (ch === '&' && command[i - 1] === '>') {
      s.token += ch;
      continue;
    }
    if (ch === '\n') {
      pushSegment();
      if (documents.length > 0) {
        const end = readHereDocuments(command, i + 1, documents);
        if (end === null) return null;
        documents = [];
        i = end - 1;
      }
      continue;
    }
    if (ch === '&' || ch === '|' || ch === ';') {
      pushSegment();
      continue;
    }
    if (ch === '\r') continue;

    if (ch === '>' || ch === '<') {
      if (/^\d$/.test(s.token)) s.token = '';
      pushToken();
      const op = /^(?:<<<|<<|>>|<|>)/.exec(command.slice(i, i + 3))![0];
      s.awaiting = { op: op as Redirect['op'], target: '' };
      s.redirects.push(s.awaiting);
      i += op.length - 1;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      pushToken();
      continue;
    }
    s.token += ch;
  }
  if (s.quote || outers.length > 0) return null;
  pushSegment();
  if (documents.length > 0) return null;
  return segments.length > 0 ? { segments } : null;
}
