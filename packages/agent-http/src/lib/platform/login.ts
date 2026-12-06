import { randomBytes } from 'node:crypto';

import { loadOrCreateSecret } from './access';

/** The browser's own token, kept apart from the api-token: only it may answer an approval prompt. */
export const BROWSER_TOKEN_FILE = 'browser-token';
const CODE_TTL_MS = 10 * 60_000;

/**
 * How the chat page gets its token. The command opens the page with a
 * one-time code in the URL fragment, and the page exchanges it. Not the token
 * itself: a URL shows up in the process list and the browser history. Not a
 * cookie: cookies are shared across every port of localhost, so a project's
 * dev server would receive it.
 */
export class Login {
  readonly browserToken: string;
  private readonly codes = new Map<string, { expires: number; workspaceRoot?: string | null }>();

  constructor(agentHome: string) {
    this.browserToken = loadOrCreateSecret(agentHome, BROWSER_TOKEN_FILE);
  }

  /** `workspaceRoot`: the folder the page opens on (null = Home); absent = what it last had. */
  issueCode(workspaceRoot?: string | null, now = Date.now()): string {
    for (const [code, { expires }] of this.codes) if (expires <= now) this.codes.delete(code);
    const code = randomBytes(24).toString('base64url');
    this.codes.set(code, { expires: now + CODE_TTL_MS, ...(workspaceRoot === undefined ? {} : { workspaceRoot }) });
    return code;
  }

  /** The browser token for a valid code, once. */
  exchange(code: string, now = Date.now()): { token: string; workspaceRoot?: string | null } | null {
    const entry = this.codes.get(code);
    this.codes.delete(code);
    if (!entry || entry.expires <= now) return null;
    const { expires: _expires, ...opened } = entry;
    return { token: this.browserToken, ...opened };
  }
}
