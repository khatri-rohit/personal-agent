import { API_MOUNTS, API_ROUTES } from '@agent/agent-models';

/**
 * This browser's sign-in to the agent on this machine. The command opens the
 * page with a one-time code in the URL fragment; the page trades it for the
 * token every request carries. The token stays in this origin's storage.
 */
const KEY = 'agent:session';

export function sessionToken(): string | undefined {
  try {
    return localStorage.getItem(KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Called when the server refuses this browser's token (a rendered app shows the sign-in screen). */
export const SIGNED_OUT_EVENT = 'agent:signed-out';

export type SignIn = {
  /** The folder the command was started in (null = Home); undefined = keep the current choice. */
  workspaceRoot?: string | null;
};

/** Trade the code in the URL, if any, before the first render. */
export async function signInFromUrl(): Promise<SignIn> {
  const code = /^#login=([\w-]+)$/.exec(window.location.hash)?.[1];
  if (!code) return {};
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  const { mount, path, method } = API_ROUTES['login.exchange'];
  try {
    const res = await fetch(API_MOUNTS[mount] + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    if (!res.ok) return {};
    const { token, workspaceRoot } = (await res.json()) as SignIn & { token: string };
    localStorage.setItem(KEY, token);
    return workspaceRoot === undefined ? {} : { workspaceRoot };
  } catch {
    // No server, or storage is off: the first request then shows the sign-in screen.
    return {};
  }
}
