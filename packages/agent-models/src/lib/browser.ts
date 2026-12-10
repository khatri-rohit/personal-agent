/**
 * Browser attach: the host talks to the user's already-open Chrome or Edge.
 * Core never sees MCP, CDP, or a process — only this port.
 */

/** Host-injected handle. Unset = this run has no browser. */
export type BrowserPort = {
  call(
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<string>;
  close(): Promise<void>;
};

/**
 * Live-browser writes. Ask/Plan strip these the same way they strip
 * edit_file and run_terminal. Snapshot, tabs, wait, and console stay.
 */
export const BROWSER_MUTATE_TOOLS = [
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_select_option',
  'browser_navigate',
  'browser_navigate_back',
] as const;

/** Every browser tool the harness ships. Host and core share this allowlist. */
export const BROWSER_TOOL_NAMES = [
  'browser_snapshot',
  'browser_navigate',
  'browser_navigate_back',
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_select_option',
  'browser_wait_for',
  'browser_tabs',
  'browser_console_messages',
] as const;

export type BrowserToolName = (typeof BROWSER_TOOL_NAMES)[number];

const BROWSER_TOOL_NAME_SET: ReadonlySet<string> = new Set(BROWSER_TOOL_NAMES);

export function isBrowserToolName(name: string): name is BrowserToolName {
  return BROWSER_TOOL_NAME_SET.has(name);
}

/** Tool result when the port is missing or the extension is not connected. */
export const BROWSER_NOT_CONNECTED =
  'Browser not connected: open Chrome with the Playwright Extension';
