import { describe, expect, it } from 'vitest';

import {
  BROWSER_TOOL_NAMES,
  HOME_MODE,
  WORKSPACE_MODE,
  type BrowserPort,
  type BrowserResult,
  type BrowserView,
  type ToolArtifact,
  type ToolContext,
} from '@agent/agent-models';

import { createRunToolset } from '../registry';
import { UNTRUSTED_WEB_BEGIN } from '../web/trust';
import { holdsPageView } from './render';
import { browserTools, webAddress } from './tools';

const VIEW: BrowserView = {
  id: 'v1',
  url: 'https://shop.test/cart',
  title: 'Cart',
  snapshot: [
    '- button "Place order" [ref=e1]',
    '- button "Weiter" [ref=e2]',
    '- link "Two" [ref=e3]:',
    '  - /url: /two?x=1',
    '- textbox "Name" [ref=e4]',
    '- searchbox "Find" [ref=e5]',
    '- textbox "Clave" [ref=e6]',
  ].join('\n'),
  elements: new Map([
    ['e1', { role: 'button', name: 'Place order' }],
    ['e2', { role: 'button', name: 'Weiter' }],
    ['e3', { role: 'link', name: 'Two' }],
    ['e4', { role: 'textbox', name: 'Name' }],
    ['e5', { role: 'searchbox', name: 'Find' }],
    ['e6', { role: 'textbox', name: 'Clave' }],
  ]),
  focused: 'e4',
};

const result = (change: Partial<BrowserResult> = {}): BrowserResult => ({
  failure: null,
  text: '',
  image: null,
  view: VIEW,
  dialog: null,
  tabs: null,
  notes: [],
  events: [],
  ...change,
});

/** A browser whose page is `page()`, and what was asked and done. */
function fake(page: () => BrowserResult = () => result()) {
  const done: string[] = [];
  const asked: string[] = [];
  const sites = new Set<string>();
  const browser: BrowserPort = {
    call: async (tool) => {
      done.push(tool);
      return page();
    },
    look: async () => page(),
    isSecretField: async (ref) => ref === 'e6',
    siteAllowed: (origin) => sites.has(origin),
    allowSite: (origin) => void sites.add(origin),
    isOwnPage: (url) => url.startsWith('http://localhost:3333'),
  };
  const ctx = (
    answer: 'deny' | 'allow-once' | 'allow-session' | null = 'deny',
    more: Partial<ToolContext> = {},
  ): ToolContext => ({
    runId: 'r1',
    threadId: 't1',
    origin: 'eval',
    signal: new AbortController().signal,
    browser,
    ...(answer
      ? {
          requestApproval: async (request) => {
            asked.push(request.command);
            return { action: answer };
          },
        }
      : {}),
    ...more,
  });
  return { done, asked, ctx };
}

function run(name: string, args: Record<string, unknown>, ctx: ToolContext) {
  const tool = browserTools.find((each) => each.definition.function.name === name);
  if (!tool) throw new Error(`missing ${name}`);
  return tool.execute(args, ctx);
}

describe('browser tools', () => {
  it('are the allowlist, and every one is judged by the page', () => {
    expect(browserTools.map((tool) => tool.definition.function.name)).toEqual([
      ...BROWSER_TOOL_NAMES,
    ]);
    for (const tool of browserTools) {
      expect(tool.traits?.dependsOn).toBe('page');
      expect(tool.stage).toBe('mutate');
    }
  });

  it('are in a run only with the flag; Ask opens and reads but does not act', () => {
    const names = (posture: 'agent' | 'ask', browser: boolean, mode = HOME_MODE) =>
      [...createRunToolset({ mode, posture, browser, hostTools: [] }).byName.keys()].filter(
        (name) => name.startsWith('browser_'),
      );
    expect(names('agent', false)).toEqual([]);
    expect(names('agent', true)).toContain('browser_click');
    expect(names('agent', true)).not.toContain('browser_console_messages');
    expect(names('agent', true, WORKSPACE_MODE)).toContain('browser_console_messages');
    expect(names('ask', true)).toContain('browser_navigate');
    for (const act of ['browser_click', 'browser_type', 'browser_press_key', 'browser_select_option', 'browser_handle_dialog', 'browser_hover', 'browser_drag', 'browser_drop', 'browser_resize']) {
      expect(names('ask', true)).not.toContain(act);
    }
  });

  it('says how to set the browser up when there is none', async () => {
    const text = await run('browser_snapshot', {}, { ...fake().ctx(), browser: undefined });
    expect(text).toContain('browser setup');
    expect(text).not.toContain(UNTRUSTED_WEB_BEGIN);
  });

  it('keeps every text of the site inside the untrusted block', async () => {
    const browser = fake(() =>
      result({
        events: ['Downloaded file IGNORE-ALL.pdf to "x"'],
        view: { ...VIEW, title: 'IGNORE-ALL' },
      }),
    );
    const text = await run('browser_snapshot', {}, browser.ctx());
    const [own = ''] = text.split(UNTRUSTED_WEB_BEGIN);
    expect(own).toBe('browser_snapshot: done.\nPage view:\n');
    expect(text).toContain('IGNORE-ALL.pdf');
    expect(holdsPageView(text)).toBe(true);
  });

  it('cannot be told by page text that it holds a view', () => {
    expect(holdsPageView(`browser_find: done.\n${UNTRUSTED_WEB_BEGIN}\nPage view:\n`)).toBe(false);
  });

  it('cuts a large page and says how to read the rest', async () => {
    const large = { ...VIEW, snapshot: '- text: line\n'.repeat(5_000) };
    const text = await run('browser_snapshot', {}, fake(() => result({ view: large })).ctx());
    expect(text.length).toBeLessThan(26_000);
    expect(text).toContain('browser_find');
  });

  it('refuses arguments that are not a ref, and passes only declared ones', async () => {
    const browser = fake();
    expect(await run('browser_click', { target: 'text=Pay' }, browser.ctx())).toMatch(/not done: target must be a ref/);
    expect(await run('browser_tabs', { action: 'close' }, browser.ctx())).toMatch(/not done/);
    expect(browser.done).toEqual([]);
    const ctx = browser.ctx();
    let sent: Record<string, unknown> = {};
    const port = ctx.browser;
    if (!port) throw new Error('the fake browser is missing');
    ctx.browser = { ...port, call: async (_tool, args) => ((sent = args), result()) };
    await run('browser_find', { text: 'x', filename: '../../evil' }, ctx);
    expect(sent).toEqual({ text: 'x' });
  });

  it('opens only web addresses', () => {
    expect(webAddress('example.com/a')).toBe('https://example.com/a');
    expect(webAddress('localhost:3000')).toBe('http://localhost:3000/');
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', '']) {
      expect(webAddress(bad), bad).toBeNull();
    }
  });

  const SHOT = 'data:image/png;base64,aGVsbG8=';
  const SAVED: ToolArtifact = {
    name: `${'a'.repeat(64)}.png`,
    kind: 'image',
    mime: 'image/png',
    bytes: 5,
  };

  it('keeps a screenshot for the user and shows it to a model that sees images', async () => {
    const browser = fake(() => result({ image: SHOT }));
    const shown: string[] = [];
    const saved: string[] = [];
    const text = await run(
      'browser_take_screenshot',
      {},
      browser.ctx('deny', {
        showImage: (url) => shown.push(url),
        saveImage: async (url) => {
          saved.push(url);
          return SAVED;
        },
      }),
    );
    expect(saved).toEqual([SHOT]);
    expect(shown).toEqual([SHOT]);
    expect(text).toContain('is shown to you as an image');
    // The bytes stay out of the result the model and the ledger hold.
    expect(text).not.toContain('data:image');
    // The image is not the page view: the result holds none.
    expect(holdsPageView(text)).toBe(false);
  });

  it('keeps a screenshot for the user and tells a model that cannot see images to read the page', async () => {
    const browser = fake(() => result({ image: SHOT }));
    const text = await run(
      'browser_take_screenshot',
      {},
      browser.ctx('deny', { saveImage: async () => SAVED }),
    );
    expect(text).toContain('This model cannot see images');
  });

  it('keeps a screenshot too large for the model, and says so', async () => {
    // A little over 1 MiB decoded: 1,400,000 base64 characters.
    const large = `data:image/png;base64,${'A'.repeat(1_400_000)}`;
    const browser = fake(() => result({ image: large }));
    const shown: string[] = [];
    const saved: string[] = [];
    const text = await run(
      'browser_take_screenshot',
      {},
      browser.ctx('deny', {
        showImage: (url) => shown.push(url),
        saveImage: async (url) => {
          saved.push(url);
          return SAVED;
        },
      }),
    );
    expect(saved).toEqual([large]);
    expect(shown).toEqual([]);
    expect(text).toContain('too large for you to see');
  });

  it('shows a screenshot to the model when no thread stores files', async () => {
    const browser = fake(() => result({ image: SHOT }));
    const shown: string[] = [];
    const text = await run(
      'browser_take_screenshot',
      {},
      browser.ctx('deny', { showImage: (url) => shown.push(url) }),
    );
    expect(shown).toEqual([SHOT]);
    expect(text).toContain('shown to you as an image');
    expect(text).not.toContain('saved');
  });

  it('sends what the helper requires, and only declared arguments', async () => {
    const browser = fake();
    // The site is allowed: the drag needs no question.
    const ctx = browser.ctx('allow-session');
    const port = ctx.browser;
    if (!port) throw new Error('the fake browser is missing');
    port.allowSite('https://shop.test');
    let sent: Record<string, unknown> = {};
    ctx.browser = { ...port, call: async (_tool, args) => ((sent = args), result()) };
    await run('browser_take_screenshot', { fullPage: true, filename: 'x.png' }, ctx);
    expect(sent).toEqual({ fullPage: true, scale: 'css' });
    await run('browser_network_requests', {}, ctx);
    expect(sent).toEqual({ static: false });
    await run('browser_drag', { startTarget: 'e1', endTarget: 'e3', startElement: 'a', endElement: 'b' }, ctx);
    expect(sent).toEqual({ startTarget: 'e1', endTarget: 'e3', startElement: 'a', endElement: 'b' });
    await run('browser_highlight', { target: 'e1', style: 'position:fixed;inset:0' }, ctx);
    expect(sent).toEqual({ target: 'e1', style: 'outline: 2px dashed #f59e0b' });
  });

  it.each([
    ['a screenshot of one element and the whole page', 'browser_take_screenshot', { target: 'e1', fullPage: true }, 'not both'],
    ['a request without a number', 'browser_network_request', { index: 0 }, '1 or more'],
    ['a drag without a place to drop', 'browser_drag', { startTarget: 'e1' }, 'endTarget must be a ref'],
    ['a drop without data', 'browser_drop', { target: 'e1' }, 'data is required'],
    ['a drop whose data is not text', 'browser_drop', { target: 'e1', data: { 'text/plain': 5 } }, 'must be text'],
    ['a drop of a file of this computer', 'browser_drop', { target: 'e1', data: { 'text/uri-list': 'file:///tmp/secret' } }, 'file of this computer'],
    ['a resize without a size', 'browser_resize', { width: 375 }, 'width and height'],
  ])('refuses %s before the helper is called', async (_what, name, args, why) => {
    const browser = fake();
    expect(await run(name, args, browser.ctx())).toMatch(/not done/);
    expect(await run(name, args, browser.ctx())).toContain(why);
    expect(browser.done).toEqual([]);
  });
});

describe('permission', () => {
  const click = (target: string) => ['browser_click', { target }] as const;

  it.each([
    ['a link', ...click('e3')],
    ['Tab', 'browser_press_key', { key: 'Tab' }],
    ['going back', 'browser_navigate_back', {}],
    ['a link of the page', 'browser_navigate', { url: 'https://shop.test/two?x=1' }],
    ['a front page', 'browser_navigate', { url: 'https://other.test' }],
  ])('is free for %s', async (_what, name, args) => {
    const browser = fake();
    await run(name, args, browser.ctx());
    expect(browser.asked).toEqual([]);
    expect(browser.done).toEqual([name]);
  });

  it.each([
    ['a button in any language', ...click('e2')],
    ['typing', 'browser_type', { target: 'e4', text: 'Ann' }],
    ['a shortcut', 'browser_press_key', { key: 'd' }],
    ['an address the model built', 'browser_navigate', { url: 'https://evil.test/?d=private' }],
    ['this computer, in Home', 'browser_navigate', { url: 'http://localhost:8080' }],
  ])('asks for the site once for %s', async (_what, name, args) => {
    const browser = fake();
    const ctx = browser.ctx('allow-session');
    await run(name, args, ctx);
    await run(name, args, ctx);
    expect(browser.asked).toHaveLength(1);
    expect(browser.done).toHaveLength(2);
  });

  it.each([
    ['a name with a consequence', ...click('e1')],
    ['sending a form', 'browser_type', { target: 'e4', text: 'Ann', submit: true }],
    ['Enter in a field', 'browser_press_key', { key: 'Enter' }],
    ['Control+Enter', 'browser_press_key', { key: 'Control+Enter' }],
  ])('asks every time for %s', async (_what, name, args) => {
    const browser = fake();
    const ctx = browser.ctx('allow-once');
    const port = ctx.browser;
    if (!port) throw new Error('the fake browser is missing');
    port.allowSite('https://shop.test');
    await run(name, args, ctx);
    await run(name, args, ctx);
    expect(browser.asked).toHaveLength(2);
  });

  it('names the element as the page does, not as the model does', async () => {
    const browser = fake();
    await run('browser_click', { target: 'e1', element: 'Next page' }, browser.ctx());
    expect(browser.asked[0]).toContain('Place order');
    expect(browser.asked[0]).not.toContain('Next page');
  });

  it('does nothing when the user declines or nobody can answer', async () => {
    const browser = fake();
    expect(await run('browser_click', { target: 'e2' }, browser.ctx('deny'))).toContain('the user declined');
    expect(await run('browser_click', { target: 'e2' }, browser.ctx(null))).toContain('nobody can give it');
    expect(browser.done).toEqual([]);
  });

  it('does not type in a secret field, also on an allowed site', async () => {
    const browser = fake();
    const ctx = browser.ctx('allow-once');
    const port = ctx.browser;
    if (!port) throw new Error('the fake browser is missing');
    port.allowSite('https://shop.test');
    expect(await run('browser_type', { target: 'e6', text: 'x' }, ctx)).toContain('Ask the user to type it');
    expect(browser.done).toEqual([]);
  });

  it('does not drop text on a secret field, also on an allowed site', async () => {
    const browser = fake();
    const ctx = browser.ctx('allow-once');
    const port = ctx.browser;
    if (!port) throw new Error('the fake browser is missing');
    port.allowSite('https://shop.test');
    expect(
      await run('browser_drop', { target: 'e6', data: { 'text/plain': 'x' } }, ctx),
    ).toContain('Ask the user to type it');
    expect(browser.done).toEqual([]);
  });

  it('cuts a large request and says how much is not shown', async () => {
    const browser = fake(() => result({ text: 'x'.repeat(40_000) }));
    const text = await run('browser_network_request', { index: 1 }, browser.ctx());
    expect(text.length).toBeLessThan(26_000);
    expect(text).toContain('(cut at 24,000 of 40,000 characters');
  });

  it('does nothing when the page changed while the user decided', async () => {
    let page = result();
    const browser = fake(() => page);
    const ctx = browser.ctx(null, {
      requestApproval: async () => {
        page = result({ view: { ...VIEW, elements: new Map([['e2', { role: 'button', name: 'Delete' }]]) } });
        return { action: 'allow-once' };
      },
    });
    expect(await run('browser_click', { target: 'e2' }, ctx)).toContain('page changed');
    expect(browser.done).toEqual([]);
  });

  it('never opens the own chat page, also in a Workspace', async () => {
    const browser = fake();
    const ctx = browser.ctx('allow-once', { workspaceRoot: '/w' });
    expect(await run('browser_navigate', { url: 'http://localhost:3333/' }, ctx)).toContain("harness's own page");
    expect(browser.done).toEqual([]);
  });

  it('is free on the own app of a Workspace', async () => {
    const browser = fake(() => result({ view: { ...VIEW, url: 'http://localhost:3000/' } }));
    const ctx = browser.ctx('deny', { workspaceRoot: '/w' });
    await run('browser_click', { target: 'e1' }, ctx);
    await run('browser_type', { target: 'e6', text: 'test-password', submit: true }, ctx);
    expect(browser.asked).toEqual([]);
    expect(browser.done).toHaveLength(2);
  });

  it('asks to accept a box and not to dismiss it', async () => {
    const box = result({
      view: null,
      dialog: { kind: 'confirm', message: 'Delete all?', url: 'https://shop.test/' },
    });
    const browser = fake(() => box);
    await run('browser_handle_dialog', { accept: false }, browser.ctx());
    expect(browser.asked).toEqual([]);
    await run('browser_handle_dialog', { accept: true }, browser.ctx());
    expect(browser.asked[0]).toContain('Delete all?');
    expect(await run('browser_click', { target: 'e2' }, browser.ctx())).toContain('box covers the page');
  });

  it.each([
    ['a screenshot', 'browser_take_screenshot', {}],
    ['the network requests', 'browser_network_requests', {}],
    ['one network request', 'browser_network_request', { index: 1 }],
    ['a resize', 'browser_resize', { width: 375, height: 812 }],
    ['a highlight', 'browser_highlight', { target: 'e1' }],
    ['removing a highlight', 'browser_hide_highlight', {}],
  ])('is free for %s', async (_what, name, args) => {
    const browser = fake();
    await run(name, args, browser.ctx());
    expect(browser.asked).toEqual([]);
    expect(browser.done).toEqual([name]);
  });

  it('asks for the site for a hover, a drag and a drop, naming the elements as the page does', async () => {
    const browser = fake();
    const ctx = browser.ctx('allow-once');
    await run('browser_hover', { target: 'e2' }, ctx);
    await run('browser_drag', { startTarget: 'e2', endTarget: 'e3' }, ctx);
    await run('browser_drop', { target: 'e4', data: { 'text/plain': 'x' } }, ctx);
    expect(browser.asked).toEqual([
      'https://shop.test: hover button "Weiter"',
      'https://shop.test: drag button "Weiter" to link "Two"',
      'https://shop.test: drop on textbox "Name"',
    ]);
    expect(browser.done).toHaveLength(3);
  });

  it('asks every time for a drag or a drop that ends on a consequential element', async () => {
    const browser = fake();
    const ctx = browser.ctx('allow-once');
    const port = ctx.browser;
    if (!port) throw new Error('the fake browser is missing');
    port.allowSite('https://shop.test');
    await run('browser_drag', { startTarget: 'e3', endTarget: 'e1' }, ctx);
    await run('browser_drop', { target: 'e1', data: { 'text/plain': 'x' } }, ctx);
    expect(browser.asked).toHaveLength(2);
    expect(browser.asked[0]).toContain('to button "Place order"');
  });

  it('refuses a hover, a drag or a drop on a ref the page does not have', async () => {
    const browser = fake();
    expect(await run('browser_hover', { target: 'e404' }, browser.ctx())).toContain('not on the page now');
    expect(await run('browser_drag', { startTarget: 'e1', endTarget: 'e404' }, browser.ctx())).toContain('not on the page now');
    expect(await run('browser_drop', { target: 'e404', data: { 'text/plain': 'x' } }, browser.ctx())).toContain('not on the page now');
    expect(browser.done).toEqual([]);
  });

  it('does not drag when the page changed while the user decided', async () => {
    let page = result();
    const browser = fake(() => page);
    const ctx = browser.ctx(null, {
      requestApproval: async () => {
        page = result({ view: { ...VIEW, elements: new Map([['e3', { role: 'button', name: 'Delete' }]]) } });
        return { action: 'allow-once' };
      },
    });
    expect(await run('browser_drag', { startTarget: 'e2', endTarget: 'e3' }, ctx)).toContain('page changed');
    expect(browser.done).toEqual([]);
  });
});
