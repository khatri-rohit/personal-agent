/**
 * Parses Playwright helper replies (the only module that knows their format).
 * Page-controlled text must not pass for structure; secrets are redacted before the model sees them.
 */

import { createHash } from 'node:crypto';

import type { BrowserElement, BrowserView } from '@agent/agent-models';

/** The reply's `### Title` sections. Only the first of each title counts. */
export function sectionsOf(reply: string): Map<string, string> {
  const sections = new Map<string, string>();
  for (const part of `\n${reply}`.split(/\n### /).slice(1)) {
    const end = part.indexOf('\n');
    const title = (end === -1 ? part : part.slice(0, end))
      .trim()
      .replace(/^Snapshot r\d+$/, 'Snapshot');
    if (!sections.has(title)) {
      sections.set(title, end === -1 ? '' : part.slice(end + 1).trimEnd());
    }
  }
  return sections;
}

/** The tool's own answer, whole: a console message may hold a line that looks like a title. */
export function resultOf(reply: string): string {
  const start = /(?:^|\n)### Result\n/.exec(reply);
  if (!start) return '';
  const body = reply.slice(start.index + start[0].length);
  const end =
    /\n### (?:Ran Playwright code|Open tabs|Page|Modal state|Events|Paused)\n/.exec(
      body,
    );
  return (end ? body.slice(0, end.index) : body).trimEnd();
}

// eslint-disable-next-line no-control-regex
const TERMINAL_COLOURS = /\u001b\[[0-9;]*m/g;

export function errorOf(
  sections: ReadonlyMap<string, string>,
  reply: string,
): string {
  return (sections.get('Error') ?? reply).replace(TERMINAL_COLOURS, '').trim();
}

export function pageUrlOf(sections: ReadonlyMap<string, string>): string | null {
  return /^- Page URL: (.*)$/m.exec(sections.get('Page') ?? '')?.[1] ?? null;
}

/** The text inside the snapshot's fence; null when the reply holds no snapshot. */
export function snapshotOf(sections: ReadonlyMap<string, string>): string | null {
  const body = sections.get('Snapshot');
  const match =
    body === undefined ? null : /^```yaml\n([\s\S]*?)\n?```$/.exec(body);
  return match ? (match[1] ?? '').trimEnd() : null;
}

const NODE = /^\s*- '?([a-z]+)(?: "((?:[^"\\]|\\.)*)")?((?: \[[^\]]*\])*)/;

function nodeOf(
  line: string,
): { role: string; name: string; attributes: string } | null {
  const match = NODE.exec(line);
  if (!match?.[1]) return null;
  return {
    role: match[1],
    name: (match[2] ?? '').replace(/''/g, "'").replace(/\\(.)/g, '$1'),
    attributes: match[3] ?? '',
  };
}

function refOf(attributes: string): string | null {
  return /\[ref=(\w+)\]/.exec(attributes)?.[1] ?? null;
}

/** The page of a `browser_snapshot` reply. `snapshot` has its secrets hidden already. */
export function viewOf(
  sections: ReadonlyMap<string, string>,
  snapshot: string,
): BrowserView {
  const elements = new Map<string, BrowserElement>();
  let focused: string | null = null;
  for (const line of snapshot.split('\n')) {
    const node = nodeOf(line);
    const ref = node && refOf(node.attributes);
    if (!node || !ref) continue;
    elements.set(ref, { role: node.role, name: node.name });
    if (node.attributes.includes('[active]')) focused = ref;
  }
  const url = pageUrlOf(sections) ?? '';
  return {
    id: createHash('sha256')
      .update(`${url}\n${snapshot.replace(/ \[ref=\w+\]/g, '')}`)
      .digest('hex')
      .slice(0, 16),
    url,
    title:
      /^- Page Title: (.*)$/m.exec(sections.get('Page') ?? '')?.[1] ?? '',
    snapshot,
    elements,
    focused,
  };
}

const SECRET_NAME =
  /\b(?:pass(?:word|code|phrase)?|pwd|pin|otp|one.?time|security code|cvv|cvc|card number)\b/i;

const TEXT_BOX = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

const VALUE =
  /^(\s*- '?[a-z]+(?: "(?:[^"\\]|\\.)*")?(?: \[[^\]]*\])*'?:)(?: (.+))?$/;

export type FilledBox = { ref: string; name: string; value: string };

function filledLines(
  lines: readonly string[],
): Map<number, FilledBox & { head: string }> {
  const filled = new Map<number, FilledBox & { head: string }>();
  let box: { indent: number; ref: string; name: string } | null = null;
  lines.forEach((line, index) => {
    const indent = line.search(/\S/);
    if (indent === -1) return;
    if (box && indent <= box.indent) box = null;
    const node = nodeOf(line);
    const match = node && VALUE.exec(line);
    if (!node || !match?.[1]) return;
    const [, head, value] = match;
    if (TEXT_BOX.has(node.role)) {
      box = { indent, ref: refOf(node.attributes) ?? '', name: node.name };
    } else if (node.role !== 'text') {
      return;
    }
    if (box && value) {
      filled.set(index, {
        head,
        ref: box.ref,
        name: box.name,
        value: unquote(value),
      });
    }
  });
  return filled;
}

function unquote(value: string): string {
  if (/^".*"$/.test(value)) {
    try {
      return String(JSON.parse(value));
    } catch {
      return value;
    }
  }
  return /^'.*'$/.test(value)
    ? value.slice(1, -1).replace(/''/g, "'")
    : value;
}

/** The text boxes that hold text, for asking the page which of them are secret. */
export function filledBoxes(text: string): FilledBox[] {
  return [...filledLines(text.split('\n')).values()];
}

/**
 * Hide what is typed in secret fields, in any text of the helper that quotes
 * the page. `isSecret` knows the values the page reported; a field whose name
 * says it is secret is hidden either way (frames of another site cannot be asked).
 */
export function hideSecrets(
  text: string,
  isSecret: (box: FilledBox) => boolean,
): string {
  const lines = text.split('\n');
  for (const [index, box] of filledLines(lines)) {
    if (SECRET_NAME.test(box.name) || isSecret(box)) {
      lines[index] = `${box.head} (hidden)`;
    }
  }
  return lines.join('\n');
}

const SECRET_KEY =
  /[A-Za-z0-9_-]*(?:pass(?:word|code|phrase)?|pwd|secret|token|api[_-]?key|cvv|cvc)[A-Za-z0-9_-]*/i;

const CREDENTIAL_HEADER = new RegExp(
  `^(\\s*(?:(?:proxy-)?authorization|(?:set-)?cookie|${SECRET_KEY.source})\\s*:\\s*).*$`,
  'gim',
);
const SECRET_JSON_FIELD = new RegExp(
  `("(${SECRET_KEY.source})"\\s*:\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|-?\\d+(?:\\.\\d+)?|true|false|null)`,
  'gi',
);
const SECRET_QUERY_FIELD = new RegExp(
  `((?:^|[?&])(${SECRET_KEY.source})=)[^&#\\s]*`,
  'gim',
);

/**
 * Hide what must not reach the model in a network reply: the value of a
 * credential header, the value of a field whose name says it is secret (in a
 * body or in an address), and every secret value the page named. A layer on
 * top: the reply is untrusted text anyway.
 */
export function hideNetworkSecrets(
  text: string,
  secrets: ReadonlySet<string>,
): string {
  let hidden = text
    .replace(CREDENTIAL_HEADER, '$1(hidden)')
    .replace(SECRET_JSON_FIELD, '$1"(hidden)"')
    .replace(SECRET_QUERY_FIELD, '$1(hidden)');
  for (const value of secrets) {
    if (value.length >= 4) hidden = hidden.replaceAll(value, '(hidden)');
  }
  return hidden;
}

export type Modal =
  | { kind: 'alert' | 'confirm' | 'prompt' | 'beforeunload'; message: string }
  | { kind: 'file_chooser' };

/** What blocks the page, or null. */
export function modalOf(sections: ReadonlyMap<string, string>): Modal | null {
  const state = sections.get('Modal state');
  if (!state) return null;
  const dialog =
    /^- \["(alert|confirm|prompt|beforeunload)" dialog with message "([\s\S]*)"\]: can be handled by /.exec(
      state,
    );
  if (dialog?.[1]) {
    return {
      kind: dialog[1] as 'alert' | 'confirm' | 'prompt' | 'beforeunload',
      message: dialog[2] ?? '',
    };
  }
  return /^- \[File chooser\]/m.test(state) ? { kind: 'file_chooser' } : null;
}

/** Downloads and closed tabs, as lines for the model. The names come from the site. */
export function eventsOf(sections: ReadonlyMap<string, string>): string[] {
  return (sections.get('Events') ?? '')
    .split('\n')
    .filter((line) => /^- (?:Downloaded file|Current tab was closed)/.test(line))
    .map((line) => line.slice(2));
}
