import {
  approximateDataUrlBytes,
  BROWSER_LIMITS,
  type BrowserResult,
  type BrowserToolName,
  type ToolContext,
  type ToolRisk,
} from '@agent/agent-models';

import type { ToolArgs, ToolTraits } from '../traits';
import type { Tool, ToolGuidance } from '../types';
import { BOTH_BROWSER, WORKSPACE_BROWSER } from '../types';
import { isPress } from './keys';
import { permit, withEarlier } from './permission';
import {
  holdsPageView,
  pageCallFailed,
  renderResult,
  type PageCall,
} from './render';

/** A ref of the snapshot: `e12`, or `f1e12` in a frame. */
const REF = /^(?:f\d+)?e\d+$/;
const WAIT_MAX_SECONDS = 30;

function text(args: ToolArgs, key: string): string {
  const value = args[key];
  return typeof value === 'string' ? value.trim() : '';
}

function badRef(args: ToolArgs, key: string): string | null {
  return REF.test(text(args, key))
    ? null
    : `${key} must be a ref from the newest page view, for example e12.`;
}

const badTarget = (args: ToolArgs): string | null => badRef(args, 'target');

function screenshotNote(saved: boolean, shown: boolean, tooLarge: boolean): string {
  if (tooLarge) {
    return saved
      ? 'The screenshot is saved with this result, but it is too large for you to see. Make the window smaller with browser_resize, or take one element with target.'
      : 'The screenshot is too large to show. Make the window smaller with browser_resize, or take one element with target.';
  }
  if (!shown) {
    return saved
      ? 'The screenshot is saved with this result. This model cannot see images: read the page with browser_snapshot.'
      : 'This model cannot see images: read the page with browser_snapshot.';
  }
  return saved
    ? 'The screenshot is saved with this result and is shown to you as an image. Later turns do not have it: take a new one to see the page as it is then.'
    : 'The screenshot is shown to you as an image with this result. Later turns do not have it: take a new one to see the page as it is then.';
}

async function keepScreenshot(
  image: string,
  ctx: ToolContext,
): Promise<Pick<BrowserResult, 'notes' | 'events'>> {
  const tooLarge = approximateDataUrlBytes(image) > BROWSER_LIMITS.screenshotMaxBytes;
  const saved = ctx.saveImage ? await ctx.saveImage(image) : null;
  if (!tooLarge) ctx.showImage?.(image);
  return {
    notes: [screenshotNote(saved !== null, Boolean(ctx.showImage) && !tooLarge, tooLarge)],
    events: [],
  };
}

function cutNetworkReply(text: string): string {
  const max = BROWSER_LIMITS.networkMaxChars;
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n(cut at ${max.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')} characters: the rest is too large to show.)`;
}

function looksLikeLocalFile(value: string): boolean {
  const text = value.trim();
  return (
    /^file:/i.test(text) ||
    /^[a-zA-Z]:[\\/]/.test(text) ||
    text.startsWith('\\\\')
  );
}

function badDropData(args: ToolArgs): string | null {
  const data = args.data;
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return 'data is required: an object of a MIME type and its text, for example {"text/plain": "hello"}.';
  }
  const values = Object.values(data);
  if (values.length === 0 || !values.every((value) => typeof value === 'string')) {
    return 'every value of data must be text.';
  }
  if (values.some((value) => looksLikeLocalFile(value))) {
    return 'data cannot name a file of this computer. Ask the user to drop it in the tab.';
  }
  return null;
}

/**
 * The address to open, or null. A bare host gets a scheme. Only http(s):
 * file:, javascript: and the browser's own pages are not for the agent.
 */
export function webAddress(raw: string): string | null {
  const typed = raw.trim();
  const local = /^(?:localhost|127\.|\[::1\])/i.test(typed);
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed)
    ? typed
    : `${local ? 'http' : 'https'}://${typed}`;
  try {
    const url = new URL(full);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.href
      : null;
  } catch {
    return null;
  }
}

type Parameter = {
  type: string;
  description: string;
  enum?: string[];
  items?: { type: string };
  additionalProperties?: { type: string };
};

type PageTool = {
  name: BrowserToolName;
  description: string;
  guidance: ToolGuidance;
  properties: Record<string, Parameter>;
  required?: string[];
  risk: ToolRisk;
  acts?: true;
  waits?: true;
  workspaceOnly?: true;
  /** When the result carries the page. */
  shows: PageCall['shows'] | ((args: ToolArgs) => PageCall['shows']);
  /** What the result's first line names after the tool. Never page text. */
  about?: (args: ToolArgs) => string;
  /** Why the arguments cannot be used, for the model to correct. */
  check?: (args: ToolArgs) => string | null;
  /** The arguments in the form the helper wants. */
  send?: (args: ToolArgs) => ToolArgs;
};

const TARGET: Parameter = {
  type: 'string',
  description: 'The ref of the element in the newest page view, e.g. e12.',
};
const ELEMENT: Parameter = {
  type: 'string',
  description: 'What the element is, in a few words, for the user to read.',
};

const TOOLS: PageTool[] = [
  {
    name: 'browser_snapshot',
    description:
      'Read the current page as a text tree. Refs such as e12 name its elements for click and type. For a large page, pass target to read one part or depth to limit the tree.',
    guidance: {
      whenToUse: [
        'You need the page as it is now, and the newest page view above is not enough.',
      ],
      whenNotToUse: [
        'A click, a navigation or a wait just returned the page. Use that view.',
      ],
      usage: ['Refs belong to the newest view.'],
    },
    properties: {
      target: {
        type: 'string',
        description: 'Optional ref: read only this element and what is in it.',
      },
      depth: {
        type: 'number',
        description: 'Optional: how many levels of the tree to show.',
      },
    },
    risk: 'read',
    // A part of the page is an answer, not the page.
    shows: (args) =>
      args.target === undefined && args.depth === undefined
        ? 'always'
        : 'never',
    about: (args) => text(args, 'target'),
    check: (args) => (args.target === undefined ? null : badTarget(args)),
  },
  {
    name: 'browser_find',
    description:
      'Search the current page for a text and return only the matching parts, with refs. Cheaper than reading a large page.',
    guidance: {
      whenToUse: ['The page is large and you look for one item or its ref.'],
      whenNotToUse: ['The item is in the page view above.'],
      usage: ['Pass a short text that is on the page. Case does not matter.'],
    },
    properties: {
      text: { type: 'string', description: 'Text to look for on the page.' },
    },
    required: ['text'],
    risk: 'read',
    shows: 'never',
    check: (args) => (text(args, 'text') ? null : 'text is required.'),
  },
  {
    name: 'browser_navigate',
    description:
      'Open a web address in the current tab and return the page. http and https only.',
    guidance: {
      whenToUse: [
        'You need a page that requires a login, runs on scripts, or must be acted on.',
      ],
      whenNotToUse: [
        'You only need to read a public page. Use web_fetch.',
      ],
      usage: [
        'Use an address the user gave or the page shows. An address that you build yourself can need permission.',
      ],
    },
    properties: {
      url: { type: 'string', description: 'The address to open.' },
    },
    required: ['url'],
    risk: 'external',
    shows: 'last',
    check: (args) =>
      webAddress(text(args, 'url'))
        ? null
        : 'url must be a full http or https address.',
    send: (args) => ({ url: webAddress(text(args, 'url')) }),
  },
  {
    name: 'browser_navigate_back',
    description: 'Go back one page in the current tab and return that page.',
    guidance: {
      whenToUse: ['You need the previous page again.'],
      whenNotToUse: ['You know the address. Use browser_navigate.'],
      usage: [],
    },
    properties: {},
    risk: 'external',
    shows: 'last',
  },
  {
    name: 'browser_click',
    description:
      'Click an element of the page and return the page after it. Some clicks ask the user first.',
    guidance: {
      whenToUse: ['The newest page view shows the element you must click.'],
      whenNotToUse: ['You have no ref for it in the newest page view.'],
      usage: ['Pass target (the ref) and element (a short description).'],
    },
    properties: { target: TARGET, element: ELEMENT },
    required: ['target'],
    risk: 'external',
    acts: true,
    shows: 'last',
    about: (args) => text(args, 'target'),
    check: badTarget,
  },
  {
    name: 'browser_type',
    description:
      'Replace the text of a field. Set submit to press Enter after it. Never for passwords, card numbers or one-time codes: the user types those in the tab.',
    guidance: {
      whenToUse: ['A field of the newest page view needs text.'],
      whenNotToUse: [
        'The field takes a password, a card number or a one-time code. Ask the user to type it in the tab.',
      ],
      usage: ['Fill the fields of one form in one turn, in order.'],
    },
    properties: {
      target: TARGET,
      element: ELEMENT,
      text: { type: 'string', description: 'The text of the field.' },
      submit: {
        type: 'boolean',
        description: 'Press Enter after typing. Default false.',
      },
    },
    required: ['target', 'text'],
    risk: 'external',
    acts: true,
    shows: (args) => (args.submit === true ? 'last' : 'never'),
    about: (args) => text(args, 'target'),
    check: (args) =>
      badTarget(args) ??
      (typeof args.text === 'string' ? null : 'text is required.'),
  },
  {
    name: 'browser_press_key',
    description:
      'Press a key or a chord in the page, e.g. Tab, Escape, ArrowDown, Enter, Control+a.',
    guidance: {
      whenToUse: ['A key does what no element can, such as Escape or ArrowDown.'],
      whenNotToUse: ['An element does it. Click it with its ref.'],
      usage: [],
    },
    properties: {
      key: { type: 'string', description: 'Key name, e.g. Enter or Tab.' },
    },
    required: ['key'],
    risk: 'external',
    acts: true,
    shows: (args) => (isPress(text(args, 'key')) ? 'last' : 'never'),
    about: (args) => text(args, 'key').replace(/\s+/g, ' ').slice(0, 40),
    check: (args) => (text(args, 'key') ? null : 'key is required.'),
    send: (args) => ({ key: text(args, 'key') }),
  },
  {
    name: 'browser_select_option',
    description: 'Choose options of a select element.',
    guidance: {
      whenToUse: ['The newest page view shows a select (combobox or listbox).'],
      whenNotToUse: ['The menu is made of buttons or links. Click them.'],
      usage: ['Pass the visible labels in values.'],
    },
    properties: {
      target: TARGET,
      element: ELEMENT,
      values: {
        type: 'array',
        description: 'Labels or values to select.',
        items: { type: 'string' },
      },
    },
    required: ['target', 'values'],
    risk: 'external',
    acts: true,
    shows: 'never',
    about: (args) => text(args, 'target'),
    check: (args) =>
      badTarget(args) ??
      (Array.isArray(args.values) &&
      args.values.every((value) => typeof value === 'string')
        ? null
        : 'values must be a list of texts.'),
  },
  {
    name: 'browser_handle_dialog',
    description:
      'Answer a confirm or prompt box that the page opened. Accepting asks the user first.',
    guidance: {
      whenToUse: ['A result says that a box is open on the page.'],
      whenNotToUse: ['No box is open.'],
      usage: ['accept false closes the box without doing what it asks.'],
    },
    properties: {
      accept: { type: 'boolean', description: 'true = OK, false = Cancel.' },
      promptText: {
        type: 'string',
        description: 'The answer to write, for a prompt box.',
      },
    },
    required: ['accept'],
    risk: 'external',
    acts: true,
    shows: 'last',
    check: (args) =>
      typeof args.accept === 'boolean' ? null : 'accept must be true or false.',
  },
  {
    name: 'browser_wait_for',
    description:
      'Wait until a text appears or is gone, or for some seconds (30 at most), and return the page.',
    guidance: {
      whenToUse: ['The page still loads, or something you need is not there yet.'],
      whenNotToUse: ['The page view above already shows what you need.'],
      usage: ['Wait for a text rather than for a time.'],
    },
    properties: {
      text: { type: 'string', description: 'Wait until this text is shown.' },
      textGone: { type: 'string', description: 'Wait until this text is gone.' },
      time: { type: 'number', description: 'Seconds, 30 at most.' },
    },
    risk: 'read',
    waits: true,
    shows: 'last',
    check: (args) =>
      text(args, 'text') || text(args, 'textGone') || typeof args.time === 'number'
        ? null
        : 'Pass text, textGone or time.',
    send: (args) =>
      typeof args.time === 'number'
        ? {
            ...args,
            time: Math.min(Math.max(args.time, 0), WAIT_MAX_SECONDS),
          }
        : args,
  },
  {
    name: 'browser_tabs',
    description:
      'List your tabs, select one, or open a new blank one. You cannot see or close the other tabs of the user.',
    guidance: {
      whenToUse: ['A link opened a new tab, or you need two pages at once.'],
      whenNotToUse: ['You work in one tab.'],
      usage: ['select needs the index from the list.'],
    },
    properties: {
      action: {
        type: 'string',
        description: 'list, select or new.',
        enum: ['list', 'select', 'new'],
      },
      index: { type: 'number', description: 'Tab index, for select.' },
    },
    required: ['action'],
    risk: 'read',
    shows: (args) => (text(args, 'action') === 'list' ? 'never' : 'last'),
    about: (args) =>
      ['list', 'select', 'new'].includes(text(args, 'action'))
        ? text(args, 'action')
        : '',
    // Not `close`: the tab can be one the user shared.
    check: (args) => {
      const action = text(args, 'action');
      if (!['list', 'select', 'new'].includes(action)) {
        return 'action must be list, select or new.';
      }
      return action === 'select' && typeof args.index !== 'number'
        ? 'select needs the index of the tab.'
        : null;
    },
  },
  {
    name: 'browser_console_messages',
    description: 'Read the console messages of the current page.',
    guidance: {
      whenToUse: ['You check a web app that you are building.'],
      whenNotToUse: ['You are not debugging a page.'],
      usage: ['Read them after you reproduced the problem.'],
    },
    properties: {
      level: {
        type: 'string',
        description: 'Lowest level to show. Default info.',
        enum: ['error', 'warning', 'info', 'debug'],
      },
    },
    risk: 'read',
    workspaceOnly: true,
    shows: 'never',
    send: (args) => ({ level: text(args, 'level') || 'info' }),
  },
  {
    name: 'browser_take_screenshot',
    description:
      'Take a screenshot of the page and return it as an image: the visible page, one element (target) or the whole scrollable page (fullPage).',
    guidance: {
      whenToUse: [
        'You need to see how the page looks: a layout, a color, a chart or a canvas.',
      ],
      whenNotToUse: [
        'You need the text of the page or a ref to act on. Use browser_snapshot.',
        'The page view above already shows what you need.',
      ],
      usage: [
        'The image comes with the result. A model that cannot see images gets a file instead.',
        'Take the visible page unless the problem is further down: a whole page is large.',
      ],
    },
    properties: {
      target: TARGET,
      element: ELEMENT,
      fullPage: {
        type: 'boolean',
        description: 'true: the whole scrollable page. Default false: the visible page.',
      },
    },
    risk: 'read',
    shows: 'never',
    about: (args) => text(args, 'target') || (args.fullPage === true ? 'full page' : ''),
    check: (args) =>
      args.target === undefined
        ? null
        : badTarget(args) ??
          (args.fullPage === true
            ? 'Pass target for one element or fullPage for the whole page, not both.'
            : null),
    send: (args) => ({ ...args, scale: 'css' }),
  },
  {
    name: 'browser_network_requests',
    description:
      'List the requests the page made since it loaded, each with its status. Images, fonts and scripts that loaded fine are left out unless static is true.',
    guidance: {
      whenToUse: [
        'You are building a web app and its data is missing or wrong: a request that failed, a wrong status, a slow call.',
      ],
      whenNotToUse: [
        'You look for an error the page printed. Use browser_console_messages.',
        'You are not debugging a web app.',
      ],
      usage: [
        'Each line starts with a number. Pass it to browser_network_request for the headers and the body.',
        'filter takes a pattern of the address, for example /api/.*user.',
      ],
    },
    properties: {
      static: {
        type: 'boolean',
        description: 'true: also images, fonts and scripts that loaded fine. Default false.',
      },
      filter: {
        type: 'string',
        description: 'Only requests whose address matches this pattern.',
      },
      all: {
        type: 'boolean',
        description: 'true: since this tab was opened, not only since the page loaded. Default false.',
      },
    },
    risk: 'read',
    workspaceOnly: true,
    shows: 'never',
    send: (args) => ({ ...args, static: args.static === true }),
  },
  {
    name: 'browser_network_request',
    description:
      'Show one request of the page in full: its status, its headers and how to get its body. Or one part only (part).',
    guidance: {
      whenToUse: [
        'browser_network_requests showed a request whose headers or body you must see.',
      ],
      whenNotToUse: ['You have no number yet. Call browser_network_requests first.'],
      usage: ['The body is often the largest part. Pass part to read only the one you need.'],
    },
    properties: {
      index: {
        type: 'number',
        description: 'The number of the request in browser_network_requests.',
      },
      part: {
        type: 'string',
        description: 'Only this part of the request. Leave it out for everything but the bodies.',
        enum: ['request-headers', 'request-body', 'response-headers', 'response-body'],
      },
    },
    required: ['index'],
    risk: 'read',
    workspaceOnly: true,
    shows: 'never',
    about: (args) => (typeof args.index === 'number' ? String(args.index) : ''),
    check: (args) =>
      typeof args.index === 'number' &&
      Number.isInteger(args.index) &&
      args.index >= 1
        ? null
        : 'index must be the number of a request from browser_network_requests, 1 or more.',
  },
  {
    name: 'browser_resize',
    description:
      'Resize the browser window to a width and a height in pixels, and return the page.',
    guidance: {
      whenToUse: [
        'The page changes with its width, or an element you need is not shown at this one.',
      ],
      whenNotToUse: ['The page is right at this size.'],
      usage: ['375x812 is a phone; 1280x720 a laptop.'],
    },
    properties: {
      width: { type: 'number', description: 'The new width in pixels.' },
      height: { type: 'number', description: 'The new height in pixels.' },
    },
    required: ['width', 'height'],
    risk: 'read',
    acts: true,
    shows: 'last',
    about: (args) =>
      typeof args.width === 'number' && typeof args.height === 'number'
        ? `${args.width}x${args.height}`
        : '',
    check: (args) =>
      typeof args.width === 'number' &&
      args.width > 0 &&
      typeof args.height === 'number' &&
      args.height > 0
        ? null
        : 'width and height are required, in pixels.',
  },
  {
    name: 'browser_hover',
    description:
      'Move the pointer over an element and return the page. For menus and tooltips that open only then.',
    guidance: {
      whenToUse: [
        'A menu, a tooltip or another element shows only while the pointer is over it.',
      ],
      whenNotToUse: [
        'The element is in the page view and you want to open it. Click it with its ref.',
      ],
      usage: ['Read the page view after the hover for the element that appeared.'],
    },
    properties: { target: TARGET, element: ELEMENT },
    required: ['target'],
    risk: 'external',
    acts: true,
    shows: 'last',
    about: (args) => text(args, 'target'),
    check: badTarget,
  },
  {
    name: 'browser_drag',
    description: 'Drag one element onto another and return the page.',
    guidance: {
      whenToUse: [
        'An item moves only by dragging: a card in a list, a file into a folder, a slider.',
      ],
      whenNotToUse: [
        'A button or a menu does the same. Use it: the page view then shows that it worked.',
      ],
      usage: ['startTarget is the item, endTarget the place it goes.'],
    },
    properties: {
      startTarget: {
        type: 'string',
        description: 'The ref of the element to drag, in the newest page view, e.g. e12.',
      },
      endTarget: {
        type: 'string',
        description: 'The ref of the element it is dropped on, e.g. e15.',
      },
      startElement: ELEMENT,
      endElement: ELEMENT,
    },
    required: ['startTarget', 'endTarget'],
    risk: 'external',
    acts: true,
    shows: 'last',
    about: (args) =>
      `${text(args, 'startTarget')} to ${text(args, 'endTarget')}`,
    check: (args) => badRef(args, 'startTarget') ?? badRef(args, 'endTarget'),
  },
  {
    name: 'browser_drop',
    description:
      'Drop text or a link on an element, as if it came from another window, and return the page. Not for files of this computer.',
    guidance: {
      whenToUse: ['A page takes text or a link by dropping it on an element.'],
      whenNotToUse: [
        'The page asks for a file from this computer. Ask the user to drop it in the tab.',
      ],
      usage: ['data maps a type to its text, for example {"text/plain": "hello"}.'],
    },
    properties: {
      target: TARGET,
      element: ELEMENT,
      data: {
        type: 'object',
        description:
          'What to drop: a MIME type and its text, for example {"text/plain": "hello"}.',
        additionalProperties: { type: 'string' },
      },
    },
    required: ['target', 'data'],
    risk: 'external',
    acts: true,
    shows: 'last',
    about: (args) => text(args, 'target'),
    check: (args) => badTarget(args) ?? badDropData(args),
  },
  {
    name: 'browser_highlight',
    description:
      'Draw a frame around an element on the page, for the user who watches the browser. The frame stays.',
    guidance: {
      whenToUse: [
        'The user watches the browser and you want to show which element you mean.',
      ],
      whenNotToUse: [
        'You need to see the page yourself. Use browser_snapshot or browser_take_screenshot.',
      ],
      usage: ['Remove the frame with browser_hide_highlight when it is no longer needed.'],
    },
    properties: { target: TARGET, element: ELEMENT },
    required: ['target'],
    risk: 'read',
    shows: 'never',
    about: (args) => text(args, 'target'),
    check: badTarget,
    send: (args) => ({ ...args, style: 'outline: 2px dashed #f59e0b' }),
  },
  {
    name: 'browser_hide_highlight',
    description:
      'Remove a frame that browser_highlight drew: one element (target), or all of them.',
    guidance: {
      whenToUse: ['A frame you drew is no longer needed.'],
      whenNotToUse: ['No frame was drawn.'],
      usage: ['Leave target out to remove every frame.'],
    },
    properties: { target: TARGET, element: ELEMENT },
    risk: 'read',
    shows: 'never',
    about: (args) => text(args, 'target'),
    check: (args) => (args.target === undefined ? null : badTarget(args)),
  },
];

const NOTHING: BrowserResult = {
  failure: null,
  text: '',
  image: null,
  view: null,
  dialog: null,
  tabs: null,
  notes: [],
  events: [],
};

/** Only what the tool declares: the helper has more (a file name to write to). */
function declaredArgs(tool: PageTool, args: ToolArgs): ToolArgs {
  return Object.fromEntries(
    Object.entries(args).filter(
      ([key, value]) =>
        Object.hasOwn(tool.properties, key) &&
        value !== undefined &&
        value !== null,
    ),
  );
}

async function run(
  tool: PageTool,
  given: ToolArgs,
  ctx: ToolContext,
): Promise<string> {
  const args = declaredArgs(tool, given);
  const about = tool.about?.(args) ?? '';
  const call: PageCall = {
    label: about ? `${tool.name} ${about}` : tool.name,
    shows: typeof tool.shows === 'function' ? tool.shows(args) : tool.shows,
  };
  const { browser } = ctx;
  if (!browser) {
    return renderResult(call, { ...NOTHING, failure: 'not_set_up' }, ctx);
  }
  // `about` is checked text only once the arguments are.
  const wrong = tool.check?.(args);
  if (wrong) {
    return renderResult({ ...call, label: tool.name }, NOTHING, ctx, wrong);
  }
  const sent = tool.send?.(args) ?? args;
  const answer = await permit(tool.name, sent, browser, ctx);
  if (!answer.allowed) {
    return renderResult(call, answer.seen, ctx, answer.why ?? undefined);
  }
  const reply = await browser.call(tool.name, sent, ctx.signal);
  let result =
    tool.name === 'browser_network_request' && !reply.failure
      ? { ...reply, text: cutNetworkReply(reply.text) }
      : reply;
  result = withEarlier(result, answer.seen);
  if (result.image) {
    result = withEarlier(result, await keepScreenshot(result.image, ctx));
  }
  return renderResult(call, result, ctx);
}

function traitsOf(tool: PageTool): ToolTraits {
  return {
    effect: tool.acts ? 'act' : 'read',
    dependsOn: 'page',
    repeatGroup: 'page',
    repeatKey: () => 'view',
    ran: holdsPageView,
    ...(tool.waits ? { waits: true as const } : {}),
    ...(tool.shows === 'never' ? { observe: true as const } : {}),
  };
}

export const browserTools: Tool[] = TOOLS.map((tool) => ({
  definition: {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: {
        type: 'object',
        properties: tool.properties,
        ...(tool.required ? { required: tool.required } : {}),
        additionalProperties: false,
      },
    },
  },
  guidance: tool.guidance,
  availability: tool.workspaceOnly ? WORKSPACE_BROWSER : BOTH_BROWSER,
  traits: traitsOf(tool),
  risk: tool.risk,
  // Reads too: every page call runs alone and in the model's order. A
  // snapshot asked for after a click must not run before it.
  stage: 'mutate',
  // The user may take minutes to answer a permission; the session limits the rest.
  ownsTimeout: true,
  classify: (result) => ({ outcome: pageCallFailed(result) ? 'error' : 'ok' }),
  execute: (args, ctx) => run(tool, args, ctx),
}));
