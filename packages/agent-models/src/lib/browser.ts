/**
 * Browser attach port and tool names. Core sees only host-injected results, not MCP/CDP.
 */

export const BROWSER_TOOL_NAMES = [
  'browser_snapshot',
  'browser_find',
  'browser_navigate',
  'browser_navigate_back',
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_select_option',
  'browser_handle_dialog',
  'browser_wait_for',
  'browser_tabs',
  'browser_console_messages',
  'browser_take_screenshot',
  'browser_network_requests',
  'browser_network_request',
  'browser_resize',
  'browser_hover',
  'browser_drag',
  'browser_drop',
  'browser_highlight',
  'browser_hide_highlight',
] as const;

export type BrowserToolName = (typeof BROWSER_TOOL_NAMES)[number];

/** Page-act tools stripped in Ask/Plan (read/navigate tools stay). */
export const BROWSER_ACT_TOOLS = [
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_select_option',
  'browser_handle_dialog',
  'browser_resize',
  'browser_hover',
  'browser_drag',
  'browser_drop',
] as const satisfies readonly BrowserToolName[];

const BROWSER_TOOL_NAME_SET: ReadonlySet<string> = new Set(BROWSER_TOOL_NAMES);

export function isBrowserToolName(name: string): name is BrowserToolName {
  return BROWSER_TOOL_NAME_SET.has(name);
}

export type BrowserElement = { role: string; name: string };

export type BrowserView = {
  id: string;
  url: string;
  title: string;
  snapshot: string;
  elements: ReadonlyMap<string, BrowserElement>;
  focused: string | null;
};

export type BrowserDialog = {
  kind: 'confirm' | 'prompt';
  message: string;
  url: string;
};

export type BrowserFailure =
  | 'not_set_up'
  | 'not_connected'
  | 'stopped'
  | 'timeout'
  | 'own_page'
  | 'failed';

export type BrowserResult = {
  failure: BrowserFailure | null;
  text: string;
  image: string | null;
  view: BrowserView | null;
  dialog: BrowserDialog | null;
  tabs: string | null;
  notes: string[];
  events: string[];
};

export type BrowserPort = {
  call(
    tool: BrowserToolName,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<BrowserResult>;
  look(signal: AbortSignal): Promise<BrowserResult>;
  isSecretField(ref: string, signal: AbortSignal): Promise<boolean>;
  siteAllowed(origin: string): boolean;
  allowSite(origin: string): void;
  isOwnPage(url: string): boolean;
};

export type PageContext = {
  place(call: {
    shows: 'always' | 'last' | 'never';
    failed: boolean;
    view: BrowserView | null;
  }): 'full' | 'unchanged' | 'none';
  refused(origin: string): boolean;
  refuse(origin: string): void;
};
