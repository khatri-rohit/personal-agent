/**
 * Stands in for the Playwright helper in tests. Speaks newline JSON-RPC over
 * stdio, never opens a browser, and answers in the text format of 0.0.87. It
 * refuses unknown and missing arguments, as the real helper does.
 *
 * The page has a name field (e2), a button that does nothing (e3), one that
 * opens an alert (e4), one that opens a confirm box (e5), one that ends the
 * helper (e6) and a password field (e7). Each call is written to FAKE_LOG.
 */
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const schemas = {
  browser_tabs: { required: ['action'], allowed: ['action', 'index'] },
  browser_snapshot: { required: [], allowed: ['target', 'depth'] },
  browser_navigate: { required: ['url'], allowed: ['url'] },
  browser_click: { required: ['target'], allowed: ['target', 'element'] },
  browser_type: { required: ['target', 'text'], allowed: ['target', 'element', 'text', 'submit'] },
  browser_handle_dialog: { required: ['accept'], allowed: ['accept', 'promptText'] },
  browser_evaluate: { required: ['function'], allowed: ['function', 'target', 'element'] },
  browser_take_screenshot: { required: ['scale'], allowed: ['target', 'element', 'fullPage', 'scale'] },
  browser_network_requests: { required: ['static'], allowed: ['static', 'filter', 'all'] },
  browser_network_request: { required: ['index'], allowed: ['index', 'part'] },
  browser_resize: { required: ['width', 'height'], allowed: ['width', 'height'] },
  browser_hover: { required: ['target'], allowed: ['target', 'element'] },
  browser_drag: { required: ['startTarget', 'endTarget'], allowed: ['startTarget', 'endTarget', 'startElement', 'endElement'] },
  browser_drop: { required: ['target'], allowed: ['target', 'element', 'data'] },
  browser_highlight: { required: ['target'], allowed: ['target', 'element', 'style'] },
  browser_hide_highlight: { required: [], allowed: ['target', 'element'] },
};

const state = { url: 'about:blank', name: '', dialog: null };

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const log = (entry) => {
  if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(entry)}\n`);
};

const ok = (text) => ({ content: [{ type: 'text', text }] });
const failed = (text) => ({ ...ok(`### Error\n${text}`), isError: true });
const page = () => `### Page\n- Page URL: ${state.url}\n- Page Title: Fake`;
const modal = () =>
  `### Modal state\n- ["${state.dialog.kind}" dialog with message "${state.dialog.message}"]: can be handled by browser_handle_dialog`;

function snapshot() {
  if (state.url === 'about:blank') return '';
  return [
    '- generic [active] [ref=e1]:',
    `  - textbox "Name" [ref=e2]${state.name ? `: ${state.name}` : ''}`,
    '  - button "Dead" [ref=e3]',
    '  - button "Alert" [ref=e4]',
    '  - button "Confirm" [ref=e5]',
    '  - button "Exit" [ref=e6]',
    '  - textbox "Clave" [ref=e7]:',
    '    - /placeholder: your key',
    '    - text: s3cret-value',
  ].join('\n');
}

function answer(name, args) {
  if (state.dialog && name !== 'browser_handle_dialog') {
    return failed(`Error: Tool "${name}" does not handle the modal state.\n${modal()}`);
  }
  switch (name) {
    case 'browser_tabs':
      return process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN === 'wrong-token'
        ? failed('Error: Playwright extension did not connect within 30s')
        : ok(`### Result\n- 0: (current) [Fake](${state.url})`);
    case 'browser_snapshot':
      return ok(`${page()}\n### Snapshot r1\n\`\`\`yaml\n${snapshot()}\n\`\`\``);
    case 'browser_navigate':
      state.url = args.url;
      return ok(page());
    case 'browser_type':
      state.name = args.text;
      return ok(`### Ran Playwright code\n\`\`\`js\nawait page.fill('${args.text}');\n\`\`\``);
    case 'browser_evaluate':
      return ok(`### Result\n${args.target ? String(args.target === 'e7') : '["s3cret-value"]'}`);
    case 'browser_handle_dialog':
      state.dialog = null;
      return ok(page());
    case 'browser_click':
      if (args.target === 'e4') state.dialog = { kind: 'alert', message: 'Saved' };
      if (args.target === 'e5') state.dialog = { kind: 'confirm', message: 'Delete all?' };
      if (args.target === 'e6') process.exit(0);
      if (state.dialog) return ok(`${page()}\n${modal()}`);
      return /^e[1-7]$/.test(args.target)
        ? ok('### Ran Playwright code\n```js\nclick\n```')
        : failed(`Error: Ref ${args.target} not found in the current page snapshot. Try capturing new snapshot.`);
    case 'browser_take_screenshot': {
      // A whole page is large: more than the harness shows.
      const data = args.fullPage ? 'A'.repeat(1_400_000) : 'aGVsbG8=';
      return {
        content: [
          { type: 'text', text: '### Result\n- [page-1.png](page-1.png)' },
          { type: 'image', data, mimeType: 'image/png' },
        ],
      };
    }
    case 'browser_network_requests':
      return ok(
        `### Result\n### Network\n1. [GET] ${state.url}api/me => [200] OK\n2. [POST] ${state.url}login?password=hunter2 => [401] Unauthorized`,
      );
    case 'browser_network_request':
      return args.part === 'request-body'
        ? ok('### Result\n### Request body\n{"user":"ann","password":"hunter2","memo":"s3cret-value"}')
        : ok(
            [
              '### Result',
              '### Request',
              '#2 [POST] https://shop.test/login',
              '',
              '  General',
              '    status:    [401] Unauthorized',
              '',
              '  Request headers:',
              '    authorization: Bearer s3cret-token',
              '    content-type: application/json',
              '',
              '  Response headers:',
              '    set-cookie: sid=s3cret-cookie',
            ].join('\n'),
          );
    case 'browser_resize':
      return ok(`### Ran Playwright code\n\`\`\`js\nawait page.setViewportSize({ width: ${args.width}, height: ${args.height} });\n\`\`\``);
    case 'browser_hover':
    case 'browser_drag':
    case 'browser_drop':
    case 'browser_highlight':
    case 'browser_hide_highlight': {
      const refs = ['target', 'startTarget', 'endTarget'].map((key) => args[key]).filter((ref) => ref !== undefined);
      return refs.every((ref) => /^e[1-7]$/.test(ref))
        ? ok(`### Ran Playwright code\n\`\`\`js\nawait page.${name}();\n\`\`\``)
        : failed(`Error: Ref ${refs.join(',')} not found in the current page snapshot. Try capturing new snapshot.`);
    }
    default:
      return failed(`Tool "${name}" not found`);
  }
}

function call(name, args) {
  log({ name, args, token: process.env.PLAYWRIGHT_MCP_EXTENSION_TOKEN ?? null, pid: process.pid });
  const schema = schemas[name];
  const unknown = schema ? Object.keys(args).filter((key) => !schema.allowed.includes(key)) : [];
  const missing = schema ? schema.required.filter((key) => args[key] === undefined) : [];
  return unknown.length + missing.length > 0
    ? failed(`Invalid arguments for tool "${name}": unknown ${unknown}, missing ${missing}`)
    : answer(name, args);
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined || id === null) return;
  if (method === 'initialize') {
    write({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-mcp', version: '0.0.0' },
      },
    });
  } else if (method === 'tools/call') {
    write({ jsonrpc: '2.0', id, result: call(params?.name ?? '', params?.arguments ?? {}) });
  } else if (method === 'ping') {
    write({ jsonrpc: '2.0', id, result: {} });
  } else {
    write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method: ${method}` } });
  }
});
