import { describe, expect, it } from 'vitest';

import {
  BROWSER_TOOL_NAMES,
  HOME_MODE,
  WORKSPACE_MODE,
  type BrowserPort,
  type BrowserResult,
  type BrowserView,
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
    for (const act of ['browser_click', 'browser_type', 'browser_press_key', 'browser_select_option', 'browser_handle_dialog']) {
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
    let sent: Record<string, unknown> = {};
    const ctx = browser.ctx();
    ctx.browser = { ...ctx.browser!, call: async (_tool, args) => ((sent = args), result()) };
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
    ctx.browser!.allowSite('https://shop.test');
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
    ctx.browser!.allowSite('https://shop.test');
    expect(await run('browser_type', { target: 'e6', text: 'x' }, ctx)).toContain('Ask the user to type it');
    expect(browser.done).toEqual([]);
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
});
