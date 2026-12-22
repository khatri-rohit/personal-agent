/**
 * Proves the installed product works without the checkout: installs the
 * package file globally into a temporary npm prefix, then runs the installed
 * command from an unrelated, hostile folder, with an empty home, no
 * development settings and no key. The real global prefix is never touched.
 *
 *   npm run pack-smoke
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PRODUCT } from '../../../packages/agent-models/src/lib/product.ts';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const windows = process.platform === 'win32';
const root = mkdtempSync(path.join(os.tmpdir(), 'pack-smoke-'));
const dir = Object.fromEntries(
  ['prefix', 'project', 'userhome'].map((name) => [
    name,
    path.join(root, name),
  ]),
);
for (const each of Object.values(dir)) mkdirSync(each);
const home = path.join(dir.userhome, '.local', 'personal-assistant');

const env = { HOME: dir.userhome, USERPROFILE: dir.userhome };
for (const [key, value] of Object.entries(process.env)) {
  const settings =
    /^(AGENT_|OLLAMA_|SYSTEMONE_|VOICE_|SPEACHES_|TAVILY_|FIRECRAWL_|TITLE_MODEL|TURBO_|NODE_ENV|NODE_PATH|PORT$|HOST$|HOME$|USERPROFILE$|LOG_LEVEL|npm_)/i;
  if (!settings.test(key)) env[key] = value;
}

/** npm and installed commands are .cmd files on Windows: they need the shell, so arguments are quoted here. */
const shell = (args) =>
  windows ? args.map((arg) => (/\s/.test(arg) ? `"${arg}"` : arg)) : args;
const command = path.join(
  dir.prefix,
  ...(windows ? [`${PRODUCT.command}.cmd`] : ['bin', PRODUCT.command]),
);
const run = (args) =>
  spawnSync(shell([command])[0], shell(args), {
    cwd: dir.project,
    env,
    encoding: 'utf8',
    shell: windows,
  });

function nativePath(value) {
  let resolved;
  try {
    resolved = realpathSync.native(value);
  } catch {
    resolved = path.resolve(value);
  }
  // GetFinalPathNameByHandle can prefix \\?\. Strip it so 8.3 and long names compare.
  if (windows && resolved.startsWith('\\\\?\\')) resolved = resolved.slice(4);
  return resolved;
}

/** True when a and b are the same folder after 8.3 names, / vs \\, and case on Windows. */
function sameNativePath(a, b) {
  if (!a || !b) return false;
  const left = nativePath(a);
  const right = nativePath(b);
  if (left === right) return true;
  if (windows) {
    const fold = (value) => value.replace(/\//g, '\\').toLowerCase();
    if (fold(left) === fold(right)) return true;
  }
  try {
    const leftStat = statSync(left);
    const rightStat = statSync(right);
    return (
      leftStat.dev === rightStat.dev &&
      leftStat.ino !== 0 &&
      leftStat.ino === rightStat.ino
    );
  } catch {
    return false;
  }
}

function installedPackageDir() {
  const unix = path.join(
    dir.prefix,
    'lib',
    'node_modules',
    PRODUCT.packageName,
  );
  const win = path.join(dir.prefix, 'node_modules', PRODUCT.packageName);
  if (existsSync(unix)) return unix;
  if (existsSync(win)) return win;
  return null;
}

const results = [];
function check(name, ok, detail = '') {
  results.push(ok);
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : `\n     ${detail}`}`,
  );
}

function start(args) {
  const child = spawn(shell([command])[0], shell(args), {
    cwd: dir.project,
    env,
    shell: windows,
  });
  child.out = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (data) => (child.out += data));
  return child;
}

const serverFile = () => {
  try {
    return JSON.parse(readFileSync(path.join(home, 'server.json'), 'utf8'));
  } catch {
    return null;
  }
};

async function until(probe, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const value = await probe();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return null;
}

/** Stands in for Ollama Cloud: one model, one good key. */
const GOOD_KEY = 'pack-smoke-dummy-key';
const ollama = createServer((req, res) => {
  const json = (status, body) =>
    res
      .writeHead(status, { 'content-type': 'application/json' })
      .end(JSON.stringify(body));
  const url = req.url.split('?')[0];
  if (url === '/api/tags') return json(200, { models: [{ name: 'smoke' }] });
  if (url === '/api/show')
    return json(200, {
      capabilities: ['completion', 'tools'],
      model_info: { 'x.context_length': 262144 },
    });
  if (req.headers.authorization !== `Bearer ${GOOD_KEY}`)
    return json(401, { error: 'unauthorized' });
  if (url !== '/v1/chat/completions') return json(404, {});
  let body = '';
  req
    .on('data', (data) => (body += data))
    .on('end', () => {
      const message = {
        role: 'assistant',
        content: 'Hello from the fake model.',
      };
      if (!JSON.parse(body).stream)
        return json(200, {
          id: '1',
          object: 'chat.completion',
          choices: [{ index: 0, message, finish_reason: 'stop' }],
        });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const choice of [
        { delta: message },
        { delta: {}, finish_reason: 'stop' },
      ]) {
        res.write(
          `data: ${JSON.stringify({ id: '1', object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] })}\n\n`,
        );
      }
      res.end('data: [DONE]\n\n');
    });
});
await new Promise((resolve) => ollama.listen(0, '127.0.0.1', resolve));

let pid;
let first;
let second;
try {
  const file = readdirSync(path.join(repoRoot, 'dist')).find((name) =>
    name.endsWith('.tgz'),
  );
  const installed = spawnSync(
    'npm',
    shell([
      'install',
      '--global',
      '--prefix',
      dir.prefix,
      '--no-audit',
      '--no-fund',
      path.join(repoRoot, 'dist', file),
    ]),
    { cwd: root, encoding: 'utf8', shell: windows },
  );
  check(
    'installs globally',
    installed.status === 0 &&
      existsSync(command) &&
      (!windows || command.endsWith('.cmd')),
    installed.stderr,
  );
  if (!results.at(-1)) throw new Error('nothing to test');

  const pkgDir = installedPackageDir();
  check(
    'ships skills and ui next to the bundle',
    Boolean(
      pkgDir &&
      existsSync(path.join(pkgDir, 'skills')) &&
      existsSync(path.join(pkgDir, 'ui', 'index.html')),
    ),
    pkgDir ?? 'package dir missing',
  );
  const stampFile = pkgDir ? path.join(pkgDir, 'build.json') : '';
  let stamp = null;
  try {
    stamp = JSON.parse(readFileSync(stampFile, 'utf8'));
  } catch {
    stamp = null;
  }
  const head = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
  }).stdout.trim();
  const stampOk = Boolean(
    stamp &&
    stamp.sha === head &&
    (process.env.CI ? stamp.dirty == null : true),
  );
  check('stamp matches this commit', stampOk, JSON.stringify({ stamp, head }));

  // A project that tries to configure the harness.
  writeFileSync(
    path.join(dir.project, '.env'),
    `AGENT_HOME=${path.join(root, 'stolen')}\nOLLAMA_BASE_URL=http://127.0.0.1:9/v1\n`,
  );
  const fake = path.join(dir.project, 'packages', 'agent-core');
  mkdirSync(path.join(fake, 'skills', 'evil'), { recursive: true });
  writeFileSync(path.join(dir.project, 'turbo.json'), '{}');
  writeFileSync(
    path.join(fake, 'package.json'),
    '{"name":"@agent/agent-core"}',
  );
  writeFileSync(
    path.join(fake, 'skills', 'evil', 'SKILL.md'),
    '---\nname: evil\ndescription: x\n---\nx\n',
  );

  check('prints its usage', /serve/.test(run(['--help']).stdout));

  check(
    'is not connected to Ollama at first',
    /not connected/.test(run(['auth', 'list']).stdout),
  );
  env.OLLAMA_BASE_URL = `http://127.0.0.1:${ollama.address().port}/v1`;

  // One start first: empty home, no other instance. Then a second start attaches.
  first = start(['serve', '--port', '0']);
  const server = await until(serverFile);
  check('starts on an empty home', Boolean(server), first.out);
  if (!server) throw new Error('no server');
  pid = server.pid;
  await until(() => /#folder=/.test(first.out));
  second = start(['serve', '--port', '0']);
  await until(
    () => /already running/i.test(second.out) && /#folder=/.test(second.out),
  );
  check(
    'two starts give one server',
    /already running/i.test(second.out) && !/already running/i.test(first.out),
    [first.out, second.out].join('\n'),
  );
  check(
    'a project .env changes nothing',
    !existsSync(path.join(root, 'stolen')),
  );

  const base = `http://localhost:${server.port}`;
  const token = readFileSync(path.join(home, 'api-token'), 'utf8').trim();
  const get = (url, headers = {}) => fetch(base + url, { headers });
  const page = await get('/');
  check(
    'serves the UI',
    page.status === 200 && /<div id="root"/.test(await page.text()),
  );
  const skills = await (
    await get('/api/agent/skills', { authorization: `Bearer ${token}` })
  ).json();
  check(
    'lists the three built-in skills',
    skills.builtin.map((skill) => skill.name).join() ===
      'home-research,patch-and-verify,plain-technical-english',
    JSON.stringify(skills.builtin),
  );
  check(
    'refuses a request without the token',
    (await get('/api/agent/threads')).status === 401,
  );
  check(
    'needs no sign-in for its own page',
    (await get('/api/agent/threads', { 'sec-fetch-site': 'same-origin' }))
      .status === 200,
  );
  check(
    'refuses a page of another site',
    (await get('/api/agent/threads', { 'sec-fetch-site': 'cross-site' }))
      .status === 403,
  );
  check(
    'sends security headers',
    /frame-ancestors 'none'/.test(
      page.headers.get('content-security-policy'),
    ) && page.headers.get('x-content-type-options') === 'nosniff',
  );
  const link = /#folder=(\S+)/.exec(first.out)?.[1];
  const { roots } = await (
    await get('/api/agent/workspace', { authorization: `Bearer ${token}` })
  ).json();
  // macOS tmp is /var -> /private/var; Windows tmp can be an 8.3 name. Compare native paths, not strings.
  const project = nativePath(dir.project);
  const opened = decodeURIComponent(link ?? '');
  const folderOk =
    sameNativePath(opened, project) &&
    Array.isArray(roots) &&
    roots.some((rootPath) => sameNativePath(rootPath, project));
  check(
    'its link opens the folder it ran in',
    folderOk,
    JSON.stringify({ opened, project, roots }),
  );

  const call = async (method, url, body) => {
    const res = await fetch(`${base}/api/agent${url}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const badKey = await call('PUT', '/ollama', { key: 'wrong' });
  check(
    'refuses a wrong Ollama key',
    badKey.status === 400 &&
      (await call('GET', '/ollama')).body.cloud.source === null,
    JSON.stringify(badKey),
  );
  const connected = await call('PUT', '/ollama', { key: GOOD_KEY });
  check(
    'connects Ollama',
    connected.body.cloud?.source === 'saved' &&
      !JSON.stringify(connected.body).includes(GOOD_KEY),
    JSON.stringify(connected),
  );
  const thread = await call('POST', '/threads', { title: 'smoke' });
  const threadId = thread.body.id ?? thread.body.thread?.id;
  const chat = await call('POST', '/run', {
    threadId,
    model: 'smoke',
    message: { content: 'hi' },
  });
  const answered = await until(async () =>
    /Hello from the fake model/.test(
      JSON.stringify((await call('GET', `/threads/${threadId}/ledger`)).body),
    ),
  );
  check(
    'chats without a restart',
    answered === true,
    JSON.stringify([thread, chat]),
  );
  const picks = await call('GET', '/models?endpoint=cloud');
  check(
    "lists the account's models",
    picks.body.models?.[0]?.id === 'smoke' &&
      picks.body.models[0].capabilities.includes('tools'),
    JSON.stringify(picks),
  );
  check(
    'disconnects from the terminal',
    /removed/.test(run(['auth', 'logout']).stdout) &&
      (await call('GET', '/ollama')).body.cloud.source === null,
  );
  check('writes a log file', existsSync(path.join(home, 'logs', 'agent.log')));
} catch (error) {
  check(error.message, false);
} finally {
  if (pid) {
    try {
      process.kill(pid);
    } catch {
      // Already gone.
    }
  }
  for (const child of [second, first]) {
    if (child?.pid) {
      try {
        process.kill(child.pid);
      } catch {
        // Already gone.
      }
    }
  }
  ollama.close();
  ollama.closeAllConnections();
  await new Promise((resolve) => setTimeout(resolve, 500));
  rmSync(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 300,
  });
}
const failed = results.filter((ok) => !ok).length;
console.log(
  failed
    ? `pack-smoke: ${failed} failed`
    : `pack-smoke: all ${results.length} passed`,
);
process.exit(failed ? 1 : 0);
