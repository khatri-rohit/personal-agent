/**
 * Page-derived permission checks for browser actions (never model text).
 */

import type {
  ApprovalOption,
  BrowserDialog,
  BrowserPort,
  BrowserResult,
  BrowserToolName,
  BrowserView,
  ToolContext,
} from '@agent/agent-models';

import type { ToolArgs } from '../traits';
import { isPress } from './keys';

export type Ask =
  | { kind: 'free' }
  | { kind: 'refuse'; why: string }
  | {
      kind: 'ask';
      origin: string;
      what: string;
      everyTime: boolean;
    };

export type SiteRules = {
  isOwnPage(url: string): boolean;
  userGave(url: string): boolean;
  workspace: boolean;
};

export type Place = { view: BrowserView | null; dialog: BrowserDialog | null };

const FREE: Ask = { kind: 'free' };

const CONSEQUENTIAL =
  /\b(?:pay|buy|purchase|order|check ?out|transfer|donate|send|submit|post|publish|share|confirm|delete|remove|subscribe|unsubscribe|authori[sz]e|grant|allow access)\b/i;

const MOVING_KEYS =
  /^(?:Shift\+)?(?:Tab|Escape|Arrow(?:Up|Down|Left|Right)|Page(?:Up|Down)|Home|End)$/i;

const TEXT_ROLES: ReadonlySet<string> = new Set([
  'textbox',
  'combobox',
  'spinbutton',
]);

const OWN_PAGE =
  "this is the harness's own page, which you cannot open or use.";
const LOOK_FIRST =
  'this ref is not on the page now. Use a ref from the newest page view.';
const NO_PAGE = 'there is no page to act on. Open a page first.';
const BOX_FIRST =
  'a box covers the page. Answer it with browser_handle_dialog first.';

function arg(args: ToolArgs, key: string): string {
  const value = args[key];
  return typeof value === 'string' ? value.trim() : '';
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

const LOCAL_HOST =
  /^(?:localhost|.*\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\])$/i;
const PRIVATE_HOST =
  /^(?:10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[f[cde][0-9a-f:]*\]|.*\.(?:local|internal|lan|home))$/i;

function ownApp(url: URL, site: SiteRules): boolean {
  return site.workspace && LOCAL_HOST.test(url.hostname);
}

function linkedFrom(view: BrowserView | null, address: URL): boolean {
  if (!view) return false;
  for (const match of view.snapshot.matchAll(/^\s*- \/url: (.+)$/gm)) {
    const raw = (match[1] ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');
    try {
      if (new URL(raw, view.url).href === address.href) return true;
    } catch {
      /* empty */
    }
  }
  return false;
}

function openRule(raw: string, at: Place, site: SiteRules): Ask {
  const url = parse(raw);
  if (!url) return { kind: 'refuse', why: 'this is not a web address.' };
  if (site.isOwnPage(url.href)) return { kind: 'refuse', why: OWN_PAGE };
  if (ownApp(url, site) || site.userGave(url.href)) return FREE;
  const inside =
    LOCAL_HOST.test(url.hostname) || PRIVATE_HOST.test(url.hostname);
  const bare =
    url.pathname === '/' && !url.search && !url.hash && !url.username;
  if (!inside && (bare || linkedFrom(at.view, url))) return FREE;
  return {
    kind: 'ask',
    origin: url.origin,
    what: `open ${url.href}`,
    everyTime: false,
  };
}

function onSite(
  pageUrl: string | undefined,
  site: SiteRules,
  what: string,
  everyTime: boolean,
): Ask {
  const url = pageUrl ? parse(pageUrl) : null;
  if (!url || url.origin === 'null') return { kind: 'refuse', why: NO_PAGE };
  if (site.isOwnPage(url.href)) return { kind: 'refuse', why: OWN_PAGE };
  if (ownApp(url, site)) return FREE;
  return { kind: 'ask', origin: url.origin, what, everyTime };
}

function isSearch(element: { role: string; name: string }): boolean {
  return (
    element.role === 'searchbox' ||
    (TEXT_ROLES.has(element.role) && /\bsearch\b/i.test(element.name))
  );
}

function named(element: { role: string; name: string }): string {
  return element.name ? `${element.role} "${element.name}"` : element.role;
}

function pressRule(
  view: BrowserView | null,
  ref: string,
  how: string,
  site: SiteRules,
): Ask {
  if (!view) return { kind: 'refuse', why: NO_PAGE };
  const element = view.elements.get(ref);
  if (!element) return { kind: 'refuse', why: LOOK_FIRST };
  const consequential = CONSEQUENTIAL.test(element.name);
  if (element.role === 'link' && !consequential) return FREE;
  return onSite(view.url, site, `${how} ${named(element)}`, consequential);
}

export function askFor(
  name: BrowserToolName,
  args: ToolArgs,
  at: Place,
  site: SiteRules,
): Ask {
  const { view, dialog } = at;
  switch (name) {
    case 'browser_navigate':
      return openRule(arg(args, 'url'), at, site);
    case 'browser_click':
      return pressRule(view, arg(args, 'target'), 'click', site);
    case 'browser_press_key': {
      const key = arg(args, 'key');
      if (MOVING_KEYS.test(key)) return FREE;
      if (!isPress(key)) return onSite(view?.url, site, `press ${key}`, false);
      if (!view) return { kind: 'refuse', why: NO_PAGE };
      const focused = view.focused
        ? view.elements.get(view.focused)
        : undefined;

      if (focused && (TEXT_ROLES.has(focused.role) || isSearch(focused))) {
        const sends = /Enter$/i.test(key) && !isSearch(focused);
        return onSite(
          view.url,
          site,
          `press ${key} in ${named(focused)}`,
          sends,
        );
      }
      return focused && view.focused
        ? pressRule(view, view.focused, `press ${key} on`, site)
        : onSite(view.url, site, `press ${key}`, true);
    }
    case 'browser_type': {
      const element = view?.elements.get(arg(args, 'target'));
      if (!view || !element) {
        return { kind: 'refuse', why: view ? LOOK_FIRST : NO_PAGE };
      }
      const submits = args.submit === true;
      return onSite(
        view.url,
        site,
        `type "${arg(args, 'text').slice(0, 200)}" in ${named(element)}${submits ? ' and press Enter' : ''}`,
        submits && !isSearch(element),
      );
    }
    case 'browser_select_option': {
      const element = view?.elements.get(arg(args, 'target'));
      if (!view || !element) {
        return { kind: 'refuse', why: view ? LOOK_FIRST : NO_PAGE };
      }
      return onSite(view.url, site, `choose in ${named(element)}`, false);
    }
    case 'browser_handle_dialog':
      if (!dialog)
        return { kind: 'refuse', why: 'no box is open on the page.' };
      return args.accept === true
        ? onSite(dialog.url, site, `accept the box "${dialog.message}"`, true)
        : FREE;
    case 'browser_hover': {
      const element = view?.elements.get(arg(args, 'target'));
      if (!view || !element) {
        return { kind: 'refuse', why: view ? LOOK_FIRST : NO_PAGE };
      }
      return onSite(view.url, site, `hover ${named(element)}`, false);
    }
    case 'browser_drag': {
      const start = view?.elements.get(arg(args, 'startTarget'));
      const end = view?.elements.get(arg(args, 'endTarget'));
      if (!view || !start || !end) {
        return { kind: 'refuse', why: view ? LOOK_FIRST : NO_PAGE };
      }
      return onSite(
        view.url,
        site,
        `drag ${named(start)} to ${named(end)}`,
        CONSEQUENTIAL.test(start.name) || CONSEQUENTIAL.test(end.name),
      );
    }
    case 'browser_drop': {
      const element = view?.elements.get(arg(args, 'target'));
      if (!view || !element) {
        return { kind: 'refuse', why: view ? LOOK_FIRST : NO_PAGE };
      }
      return onSite(
        view.url,
        site,
        `drop on ${named(element)}`,
        CONSEQUENTIAL.test(element.name),
      );
    }
    case 'browser_snapshot':
    case 'browser_find':
    case 'browser_navigate_back':
    case 'browser_wait_for':
    case 'browser_tabs':
    case 'browser_console_messages':
    case 'browser_take_screenshot':
    case 'browser_network_requests':
    case 'browser_network_request':
    case 'browser_resize':
    case 'browser_highlight':
    case 'browser_hide_highlight':
      return FREE;
  }
}

const NEVER_ASKS: ReadonlySet<BrowserToolName> = new Set([
  'browser_snapshot',
  'browser_find',
  'browser_navigate_back',
  'browser_wait_for',
  'browser_tabs',
  'browser_console_messages',
  'browser_take_screenshot',
  'browser_network_requests',
  'browser_network_request',
  'browser_resize',
  'browser_highlight',
  'browser_hide_highlight',
]);

const ONCE: ApprovalOption[] = [
  { id: 'deny', label: "Don't allow" },
  { id: 'allow-once', label: 'Allow once' },
];
const FOR_SITE: ApprovalOption[] = [
  ...ONCE,
  { id: 'allow-session', label: 'Allow on this site in this chat' },
];

const NOBODY_TO_ASK =
  "it needs the user's permission and nobody can give it in this run. Do the rest of the task, and say which step still needs the user.";
const DECLINED =
  'the user declined. Do the rest of the task without it, and say which step still needs the user.';
const SITE_DECLINED =
  'the user does not allow actions on this site. Do the rest of the task without it.';
const PAGE_MOVED =
  'the page changed while the user decided, so nothing was done. Read the page again before you decide.';
const SECRET_FIELD =
  'this field takes a password, a card number or a one-time code. Ask the user to type it in the tab, then continue.';

export type Permission =
  | { allowed: true; seen: BrowserResult | null }
  | { allowed: false; why: string | null; seen: BrowserResult };

function sameTarget(before: Place, now: Place, args: ToolArgs): boolean {
  if (before.dialog || now.dialog) {
    return before.dialog?.message === now.dialog?.message;
  }
  const beforeView = before.view;
  const nowView = now.view;
  if (!beforeView || !nowView) return false;
  if (parse(beforeView.url)?.origin !== parse(nowView.url)?.origin) {
    return false;
  }
  const targets = ['target', 'startTarget', 'endTarget']
    .map((key) => arg(args, key))
    .filter(Boolean);

  if (targets.length === 0 && beforeView.focused !== nowView.focused) {
    return false;
  }
  const refs = targets.length > 0 ? targets : [beforeView.focused || ''];
  return refs.every((ref) => {
    const was = beforeView.elements.get(ref);
    const is = nowView.elements.get(ref);
    return was?.role === is?.role && was?.name === is?.name;
  });
}

export function withEarlier(
  result: BrowserResult,
  earlier: Pick<BrowserResult, 'notes' | 'events'> | null,
): BrowserResult {
  if (!earlier) return result;
  return {
    ...result,
    notes: [...earlier.notes, ...result.notes],
    events: [...earlier.events, ...result.events],
  };
}

export async function permit(
  name: BrowserToolName,
  args: ToolArgs,
  browser: BrowserPort,
  ctx: ToolContext,
): Promise<Permission> {
  if (NEVER_ASKS.has(name)) return { allowed: true, seen: null };
  const seen = await browser.look(ctx.signal);
  const yes: Permission = { allowed: true, seen };
  const no = (why: string | null, at = seen): Permission => ({
    allowed: false,
    why,
    seen: at,
  });
  const opens = name === 'browser_navigate';

  const unusable =
    seen.failure !== null &&
    !(opens && (seen.failure === 'own_page' || seen.failure === 'failed'));
  if (unusable) return no(null);
  if (seen.dialog && !opens && name !== 'browser_handle_dialog') {
    return no(BOX_FIRST);
  }

  const site: SiteRules = {
    isOwnPage: (url) => browser.isOwnPage(url),
    userGave: (url) => ctx.trustsWebUrl?.(url) === true,
    workspace: ctx.workspaceRoot !== undefined,
  };
  const ask = askFor(name, args, seen, site);
  if (ask.kind === 'refuse') return no(ask.why);
  if (ask.kind === 'free') return yes;

  if (
    (name === 'browser_type' || name === 'browser_drop') &&
    (await browser.isSecretField(arg(args, 'target'), ctx.signal))
  ) {
    return no(SECRET_FIELD);
  }
  if (!ask.everyTime && browser.siteAllowed(ask.origin)) return yes;
  if (ctx.page?.refused(ask.origin)) return no(SITE_DECLINED);
  if (!ctx.requestApproval) return no(NOBODY_TO_ASK);

  const { action } = await ctx.requestApproval({
    kind: 'browser',
    command: `${ask.origin}: ${ask.what}`,
    options: ask.everyTime ? ONCE : FOR_SITE,
  });
  if (action === 'deny') {
    if (!ask.everyTime) ctx.page?.refuse(ask.origin);
    return no(DECLINED);
  }
  if (action === 'allow-session') browser.allowSite(ask.origin);
  if (opens) return yes;

  const now = await browser.look(ctx.signal);
  const both = withEarlier(now, seen);
  return sameTarget(seen, now, args)
    ? { allowed: true, seen: both }
    : no(PAGE_MOVED, both);
}
