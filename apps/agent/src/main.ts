/** CLI entry: web/serve, auth, browser, run, doctor, update. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { errorText, PRODUCT } from '@agent/agent-models';

import { authCommand } from './auth';
import { browserCommand } from './browser';
import { doctorCommand, hasGit } from './doctor';
import { runCommand } from './run';
import { devEnvVariables, resolveInstall, takeDevEnv } from './runtime';
import { say } from './say';
import { serve } from './serve';
import { pageLink } from './server-client';
import { updateCommand } from './update';

const install = resolveInstall(__dirname);

const USAGE = `${PRODUCT.command} [command] [options]

  web, start (the default)
      Opens the chat in your browser, on the folder you run it in. One server
      runs per home: a second start opens its folder in the running one.
      Ctrl+C in the first terminal stops it.
  serve
      The same server, without opening a browser.

  Options for both:
      --port <n>     Use this port (default: the last one used, else 3333, else a free one).
      --home <dir>   Where threads, settings and logs are kept.
      --no-ui        The API only.
      --host <name>  Bind to this address (default localhost).

  auth login | logout [ollama | opencode] [--home <dir>]
  auth list [--home <dir>]
      Connect an account from the terminal. Without a name: Ollama.

  browser setup | status | remove [--home <dir>]
      Let the agent use your own Chrome. Setup is needed once.

  run "<query>" [--ask] [--workspace <dir>] [--mode home]
      [--provider cloud | local | opencode | opencode-go] [--model <id>]
      One isolated run in this terminal, on the folder you run it in (no threads,
      memory or user skills). It can edit files there; --ask only reads.
      --mode home answers without files. Without --provider: Ollama Cloud.

  doctor [--home <dir>]
      What this install found, for a bug report.

  update [--check] [--home <dir>]
      Install the latest published package from npm. --check only reports.

  --version, --help`;

type Flags = { values: Map<string, string>; switches: Set<string> };

function parseFlags(
  argv: string[],
  valued: string[],
  switches: string[],
): Flags {
  const flags: Flags = { values: new Map(), switches: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (!arg.startsWith('--')) throw new Error(`unexpected argument "${arg}"`);
    const [name, inline] = arg.slice(2).split('=', 2) as [
      string,
      string | undefined,
    ];
    if (switches.includes(name)) {
      flags.switches.add(name);
      continue;
    }
    if (!valued.includes(name)) throw new Error(`unknown option --${name}`);
    const value = inline ?? argv[++i];
    if (value === undefined) throw new Error(`--${name} needs a value`);
    flags.values.set(name, value);
  }
  return flags;
}

function openBrowser(url: string): boolean {
  if (process.env.SSH_CONNECTION) return false;
  if (
    process.platform === 'linux' &&
    !process.env.DISPLAY &&
    !process.env.WAYLAND_DISPLAY
  )
    return false;
  const [cmd, args] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '""', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true })
    .on('error', () => undefined)
    .unref();
  return true;
}

async function serveCommand(
  argv: string[],
  open: boolean,
  development: boolean,
): Promise<number> {
  const flags = parseFlags(argv, ['home', 'port', 'host', 'ui-url'], ['no-ui']);
  const home = flags.values.get('home');
  const portFlag = flags.values.get('port');
  const port = portFlag === undefined ? undefined : Number(portFlag);
  if (
    port !== undefined &&
    (!Number.isInteger(port) || port < 0 || port > 65535)
  )
    throw new Error('--port must be a port number');
  const ui = !flags.switches.has('no-ui');
  const folder = development ? undefined : process.cwd();

  const uiUrl = flags.values.get('ui-url');
  const result = await serve({
    install,
    ...(home ? { home: path.resolve(home) } : {}),
    host: flags.values.get('host') ?? 'localhost',
    ...(port === undefined ? {} : { port }),
    ui,
    ...(uiUrl ? { uiUrl } : {}),
  });
  const { server } = result;

  if (!result.started) {
    say(`\n  Already running (pid ${server.pid}), on port ${server.port}.`);
    if (result.runsOtherCode)
      say(
        '  It runs another version: stop it (Ctrl+C in its terminal) and start again to use this one.',
      );
  }
  if (ui) {
    const { url, refused } = await pageLink(server, folder, uiUrl);
    if (refused) say(`\n  ${refused} Opening Home chat instead.`);
    say(`\n  ${PRODUCT.title}: ${url}`);
    if (open && !openBrowser(url))
      say('  No browser here: open the link yourself.');
  }
  say(`  Home: ${server.agentHome}\n`);
  if (!result.started) return 0;
  if (!hasGit())
    say('  Git is not installed: changes the agent makes cannot be undone.\n');
  return new Promise<number>(() => undefined);
}

async function main(argv: string[]): Promise<number> {
  const devEnv = takeDevEnv(argv);
  const devEnvFile = devEnv.file ? path.resolve(devEnv.file) : null;
  if (devEnvFile && !existsSync(devEnvFile))
    say(
      `  Note: ${devEnvFile} does not exist, so no development settings are used.`,
    );
  if (devEnvFile)
    Object.assign(process.env, devEnvVariables(devEnvFile, process.env));
  const development = devEnvFile !== null;

  const [command, ...rest] = devEnv.rest;
  if (
    command === undefined ||
    (command.startsWith('--') && !['--help', '--version'].includes(command))
  ) {
    return serveCommand(devEnv.rest, true, development);
  }
  switch (command) {
    case 'serve':
      return serveCommand(rest, false, development);
    case 'web':
    case 'start':
      return serveCommand(rest, true, development);
    case 'auth': {
      const [action, named, ...others] = rest;
      const provider = named?.startsWith('--') ? undefined : named;
      const options = provider === undefined ? rest.slice(1) : others;
      const home = parseFlags(options, ['home'], []).values.get('home');
      return authCommand(
        action,
        provider,
        home ? path.resolve(home) : undefined,
        install.build?.version ?? null,
      );
    }
    case 'browser': {
      const [action, ...options] = rest;
      const home = parseFlags(options, ['home'], []).values.get('home');
      return browserCommand(action, home ? path.resolve(home) : undefined);
    }
    case 'doctor': {
      const home = parseFlags(rest, ['home'], []).values.get('home');
      return doctorCommand(install, home ? path.resolve(home) : undefined);
    }
    case 'run':
      return runCommand(rest, install);
    case 'update': {
      const flags = parseFlags(rest, ['home'], ['check']);
      const home = flags.values.get('home');
      return updateCommand(install, {
        ...(home ? { home: path.resolve(home) } : {}),
        check: flags.switches.has('check'),
      });
    }
    case '--version':
    case '-v':
      say(install.build?.version ?? 'development');
      return 0;
    case 'help':
    case '--help':
    case '-h':
      say(USAGE);
      return 0;
    default:
      console.error(`unknown command "${command}"\n\n${USAGE}`);
      return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`${errorText(err)}\n`);
    // On Windows, Node crashes when it is told to exit while a request's connection is closing.
    process.exitCode = 1;
    setTimeout(() => process.exit(), 1_000).unref();
  },
);
