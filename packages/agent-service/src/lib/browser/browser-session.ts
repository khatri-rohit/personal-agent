/**
 * One thread's MCP session to the user's Chrome: tool calls, secret redaction, screenshots.
 */

import { commandEnv } from '@agent/agent-core';
import {
  BROWSER_LIMITS,
  isBrowserToolName,
  PRODUCT,
  type BrowserDialog,
  type BrowserFailure,
  type BrowserPort,
  type BrowserResult,
  type BrowserToolName,
} from '@agent/agent-models';
import type { LaunchAnswer } from './browser-launch';
import {
  errorOf,
  eventsOf,
  filledBoxes,
  hideNetworkSecrets,
  hideSecrets,
  modalOf,
  pageUrlOf,
  resultOf,
  sectionsOf,
  snapshotOf,
  viewOf,
  type FilledBox,
} from './browser-text';

export type BrowserSession = {
  readonly port: BrowserPort;
  beginRun(): void;
  close(): Promise<void>;
};

export type BrowserSessionOptions = {
  launch(): Promise<LaunchAnswer>;
  sites: Set<string>;
  isOwnPage(url: string): boolean;
};

type Failed = { failure: BrowserFailure; text: string };
type Reply = {
  failure: null;
  text: string;
  image: string | null;
  isError: boolean;
};
function loadMcpClient() {
  return import('@modelcontextprotocol/sdk/client/index.js');
}
type McpClient = InstanceType<
  Awaited<ReturnType<typeof loadMcpClient>>['Client']
>;
type Helper = { client: McpClient; stopped: boolean };

const MAYBE_DONE =
  'It is not known whether this happened. Look at the page before you try again.';

const SECRET_FIELDS = `input[type=password], input[autocomplete^=cc-], input[autocomplete=one-time-code], input[autocomplete$=-password]`;
const READ_SECRETS = `() => { const out = []; const walk = (doc) => { for (const el of doc.querySelectorAll('${SECRET_FIELDS}')) if (el.value) out.push(el.value); for (const frame of doc.querySelectorAll('iframe')) { try { if (frame.contentDocument) walk(frame.contentDocument); } catch { /* another site */ } } }; walk(document); return out; }`;
const IS_SECRET = `(el) => el.matches('${SECRET_FIELDS}')`;

const QUOTES_PAGE: ReadonlySet<BrowserToolName> = new Set([
  'browser_find',
  'browser_console_messages',
]);

const NETWORK_TOOLS: ReadonlySet<BrowserToolName> = new Set([
  'browser_network_requests',
  'browser_network_request',
]);

function textOf(result: unknown): string {
  const blocks = (result as { content?: unknown } | null)?.content;
  if (!Array.isArray(blocks)) return '';
  return blocks
    .map((block: { type?: unknown; text?: unknown } | null) =>
      block?.type === 'text' && typeof block.text === 'string'
        ? block.text
        : '',
    )
    .filter(Boolean)
    .join('\n');
}

function imageOf(result: unknown): string | null {
  const blocks = (result as { content?: unknown } | null)?.content;
  if (!Array.isArray(blocks)) return null;
  for (const block of blocks as { type?: unknown; data?: unknown; mimeType?: unknown }[]) {
    if (
      block?.type === 'image' &&
      typeof block.data === 'string' &&
      typeof block.mimeType === 'string'
    ) {
      return `data:${block.mimeType};base64,${block.data}`;
    }
  }
  return null;
}

function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(commandEnv())) {
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...extra };
}

function noPage(failure: BrowserFailure | null, text: string): BrowserResult {
  return {
    failure,
    text,
    image: null,
    view: null,
    dialog: null,
    tabs: null,
    notes: [],
    events: [],
  };
}

export function createBrowserSession(
  options: BrowserSessionOptions,
): BrowserSession {
  const lifetime = new AbortController();
  let helper: Helper | null = null;
  let connecting: Promise<Helper | Failed> | null = null;
  let connectedBefore = false;
  let reconnected = false;
  let unreachable: Failed | null = null;
  let lastUrl = '';
  const secretValues = new Set<string>();
  const plainBoxes = new Set<string>();

  const boxKey = (box: FilledBox) => `${lastUrl}\n${box.ref}\n${box.value}`;

  async function drop(target: Helper): Promise<void> {
    target.stopped = true;
    if (helper === target) helper = null;
    await target.client.close().catch(() => undefined);
  }

  async function send(
    target: Helper,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    ms: number = BROWSER_LIMITS.callMs,
  ): Promise<Reply | Failed> {
    const limit = AbortSignal.timeout(ms);
    try {
      const result = await target.client.callTool(
        { name: tool, arguments: args },
        undefined,
        {
          signal: AbortSignal.any([signal, lifetime.signal, limit]),
          timeout: ms + 5_000,
        },
      );
      return {
        failure: null,
        text: textOf(result),
        image: imageOf(result),
        isError: result.isError === true,
      };
    } catch (error) {
      if (signal.aborted) throw error;
      if (limit.aborted && !target.stopped) {
        return { failure: 'timeout', text: MAYBE_DONE };
      }
      await drop(target);
      return { failure: 'stopped', text: MAYBE_DONE };
    }
  }

  async function start(): Promise<Helper | Failed> {
    const launch = await options.launch();
    if ('failure' in launch) return launch;
    const [{ Client }, { StdioClientTransport }] = await Promise.all([
      loadMcpClient(),
      import('@modelcontextprotocol/sdk/client/stdio.js'),
    ]);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [launch.cli, ...launch.args],
      env: childEnv(launch.env),
      cwd: launch.cwd,
      stderr: 'ignore',
    });
    const target: Helper = {
      client: new Client({ name: PRODUCT.title, version: '1.0.0' }),
      stopped: false,
    };
    target.client.onclose = () => {
      target.stopped = true;
      if (helper === target) helper = null;
    };
    try {
      await target.client.connect(transport, {
        signal: lifetime.signal,
        timeout: BROWSER_LIMITS.callMs,
      });
      const hello = await send(
        target,
        'browser_tabs',
        { action: 'list' },
        lifetime.signal,
        launch.connectMs,
      );
      if (hello.failure || hello.isError) {
        await drop(target);
        return {
          failure: 'not_connected',
          text: hello.failure
            ? ''
            : errorOf(sectionsOf(hello.text), hello.text),
        };
      }
    } catch {
      await drop(target);
      return { failure: 'stopped', text: 'The browser helper did not start.' };
    }
    helper = target;
    reconnected = connectedBefore;
    connectedBefore = true;
    return target;
  }

  async function connect(
    signal: AbortSignal,
    notes: string[],
  ): Promise<Helper | Failed> {
    if (lifetime.signal.aborted) {
      return { failure: 'stopped', text: 'The browser connection was closed.' };
    }
    if (helper) {
      tellReconnected(notes);
      return helper;
    }
    if (unreachable) return unreachable;
    connecting ??= start().finally(() => {
      connecting = null;
    });
    const answer = await untilAborted(connecting, signal);
    if ('failure' in answer) {
      unreachable = answer;
      return answer;
    }
    tellReconnected(notes);
    return answer;
  }

  function tellReconnected(notes: string[]): void {
    if (!reconnected) return;
    reconnected = false;
    notes.push(
      'The browser was connected again. Earlier tabs can be gone: check the page before you act.',
    );
  }

  async function learnSecrets(
    target: Helper,
    snapshot: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const unknown = filledBoxes(snapshot).filter(
      (box) => !secretValues.has(box.value) && !plainBoxes.has(boxKey(box)),
    );
    if (unknown.length === 0) return true;
    const reply = await send(
      target,
      'browser_evaluate',
      { function: READ_SECRETS },
      signal,
      BROWSER_LIMITS.askMs,
    );
    if (reply.failure || reply.isError) return false;
    let values: unknown;
    try {
      values = JSON.parse(resultOf(reply.text));
    } catch {
      return false;
    }
    if (!Array.isArray(values)) return false;
    for (const value of values) {
      secretValues.add(String(value).replace(/\s+/g, ' ').trim());
    }
    for (const box of unknown) {
      if (!secretValues.has(box.value)) plainBoxes.add(boxKey(box));
    }
    return true;
  }

  async function clean(
    target: Helper,
    text: string,
    signal: AbortSignal,
  ): Promise<string> {
    const asked = await learnSecrets(target, text, signal);
    return hideSecrets(text, (box) => !asked || secretValues.has(box.value));
  }

  async function settleModal(
    target: Helper,
    reply: string,
    signal: AbortSignal,
    said: Pick<BrowserResult, 'notes' | 'events'>,
  ): Promise<BrowserDialog | null> {
    let sections = sectionsOf(reply);
    for (let i = 0; i < 5; i++) {
      const modal = modalOf(sections);
      if (!modal) return null;
      lastUrl = pageUrlOf(sections) ?? lastUrl;
      let answer: Reply | Failed;
      if (modal.kind === 'file_chooser') {
        answer = await send(target, 'browser_file_upload', {}, signal);
        said.notes.push(
          'The page asked for a file. Uploading is not available: ask the user to do it in the tab.',
        );
      } else if (modal.kind === 'alert') {
        answer = await send(
          target,
          'browser_handle_dialog',
          { accept: true },
          signal,
        );
        said.events.push(`Alert shown by the page: ${modal.message}`);
      } else {
        return {
          kind: modal.kind === 'prompt' ? 'prompt' : 'confirm',
          message: modal.message,
          url: lastUrl,
        };
      }
      if (answer.failure) return null;
      sections = sectionsOf(answer.text);
      said.events.push(...eventsOf(sections));
    }
    return null;
  }

  async function lookWith(
    target: Helper,
    signal: AbortSignal,
  ): Promise<BrowserResult> {
    const said = { notes: [] as string[], events: [] as string[] };
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await send(target, 'browser_snapshot', {}, signal);
      if (reply.failure)
        return { ...noPage(reply.failure, reply.text), ...said };
      const sections = sectionsOf(reply.text);
      said.events.push(...eventsOf(sections));
      if (reply.isError) {
        const blocked = modalOf(sections) !== null;
        const dialog = await settleModal(target, reply.text, signal, said);
        if (dialog) {
          return { ...noPage(null, ''), dialog, ...said };
        }
        if (blocked) continue;
        return { ...noPage('failed', errorOf(sections, reply.text)), ...said };
      }
      lastUrl = pageUrlOf(sections) ?? '';
      if (options.isOwnPage(lastUrl))
        return { ...noPage('own_page', ''), ...said };
      const snapshot = await clean(target, snapshotOf(sections) ?? '', signal);
      return {
        ...noPage(null, ''),
        view: viewOf(sections, snapshot),
        tabs: sections.get('Open tabs') ?? null,
        ...said,
      };
    }
    return { ...noPage('failed', 'A box on the page stays open.'), ...said };
  }

  const port: BrowserPort = {
    async call(tool, args, signal) {
      if (!isBrowserToolName(tool)) {
        return noPage('failed', 'This browser tool is not available.');
      }
      const said = { notes: [] as string[], events: [] as string[] };
      const target = await connect(signal, said.notes);
      if ('failure' in target) return noPage(target.failure, target.text);
      const whole = args.target === undefined && args.depth === undefined;
      if (tool === 'browser_snapshot' && whole) {
        const seen = await lookWith(target, signal);
        return { ...seen, notes: [...said.notes, ...seen.notes] };
      }

      const reply = await send(target, tool, args, signal);
      if (reply.failure) {
        return { ...noPage(reply.failure, reply.text), ...said };
      }
      const sections = sectionsOf(reply.text);
      let text = reply.isError
        ? errorOf(sections, reply.text)
        : tool === 'browser_snapshot'
          ? (snapshotOf(sections) ?? '')
          : resultOf(reply.text);
      if (
        !reply.isError &&
        (tool === 'browser_snapshot' || tool === 'browser_find')
      ) {
        text = await clean(target, text, signal);
      }
      const failure = reply.isError ? 'failed' : null;

      if (!QUOTES_PAGE.has(tool) || reply.isError) {
        said.events.push(...eventsOf(sections));
        const dialog = await settleModal(target, reply.text, signal, said);
        if (dialog) return { ...noPage(failure, text), dialog, ...said };
      }
      const seen = target.stopped
        ? noPage('stopped', MAYBE_DONE)
        : await lookWith(target, signal);
      const safeText =
        !reply.isError && NETWORK_TOOLS.has(tool)
          ? hideNetworkSecrets(text, secretValues)
          : text;
      const image =
        tool === 'browser_take_screenshot' && !reply.isError ? reply.image : null;
      return {
        failure: seen.failure === 'own_page' ? 'own_page' : failure,
        text: seen.failure === 'own_page' ? '' : safeText,
        image: seen.failure === 'own_page' ? null : image,
        view: seen.view,
        dialog: seen.dialog,
        tabs: seen.tabs,
        notes: [...said.notes, ...seen.notes],
        events: [...said.events, ...seen.events],
      };
    },

    async look(signal) {
      const notes: string[] = [];
      const target = await connect(signal, notes);
      if ('failure' in target) return noPage(target.failure, target.text);
      const seen = await lookWith(target, signal);
      return { ...seen, notes: [...notes, ...seen.notes] };
    },

    async isSecretField(ref, signal) {
      const target = await connect(signal, []);
      if ('failure' in target) return true;
      const reply = await send(
        target,
        'browser_evaluate',
        { target: ref, element: 'field', function: IS_SECRET },
        signal,
        BROWSER_LIMITS.askMs,
      );
      return (
        reply.failure !== null ||
        reply.isError ||
        resultOf(reply.text).trim() !== 'false'
      );
    },

    siteAllowed: (origin) => options.sites.has(origin),
    allowSite: (origin) => void options.sites.add(origin),
    isOwnPage: options.isOwnPage,
  };

  return {
    port,
    beginRun() {
      unreachable = null;
    },
    async close() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      await connecting?.catch(() => undefined);
      const open = helper;
      helper = null;
      await open?.client.close().catch(() => undefined);
    },
  };
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    void work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}
