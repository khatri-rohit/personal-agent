import { describe, expect, it } from 'vitest';

import type { ApprovalRule } from '@agent/agent-models';

import { tokenizeCommand } from './command-tokenizer';
import { evaluateCommand, type CommandHost } from './command-policy';

const ROOT = 'C:\\work\\repo';
const WIN: CommandHost = { platform: 'win32', shell: 'powershell' };
const GIT_BASH: CommandHost = { platform: 'win32', shell: 'bash' };

const commandRule = (tokens: string[], scope: 'session' | 'persistent' = 'session'): ApprovalRule => ({
  kind: 'command',
  tokens,
  scope,
});
const pathRule = (pathPrefix: string): ApprovalRule => ({ kind: 'path', pathPrefix, scope: 'persistent' });

describe('tokenizeCommand', () => {
  it('splits commands on operators', () => {
    const parsed = tokenizeCommand('npm run dev && git status');
    expect(parsed?.segments.map((s) => s.tokens)).toEqual([
      ['npm', 'run', 'dev'],
      ['git', 'status'],
    ]);
  });

  it('keeps a quoted word as one token without the quotes', () => {
    const parsed = tokenizeCommand('echo "my file.txt" > out.txt');
    expect(parsed?.segments[0]?.tokens).toEqual(['echo', 'my file.txt', '>', 'out.txt']);
  });

  it('does not split a redirect merge like 2>&1', () => {
    const parsed = tokenizeCommand('node build.js 2>&1');
    expect(parsed?.segments).toHaveLength(1);
    expect(parsed?.segments[0]?.tokens).toEqual(['node', 'build.js', '2', '>', '&1']);
  });

  it('fails closed on an unbalanced quote', () => {
    expect(tokenizeCommand('echo "oops')).toBeNull();
  });

  it('treats a command of only quotes as untokenizable', () => {
    expect(tokenizeCommand('""')).toBeNull();
  });

  it('splits command substitution into its own command, inside double quotes too', () => {
    for (const command of ['echo $(cat .env)', 'echo "x $(cat .env) y"', 'echo `cat .env`', '(cat .env)']) {
      const tokens = tokenizeCommand(command)?.segments.map((s) => s.tokens);
      expect(tokens, command).toContainEqual(['cat', '.env']);
    }
    expect(tokenizeCommand('echo "x $(date) y"')?.segments.at(-1)?.tokens).toEqual(['echo', 'x $() y']);
  });

  it("keeps single-quoted text literal, and fails closed on an unclosed bracket", () => {
    expect(tokenizeCommand("echo '$(cat .env)'")?.segments).toEqual([{ tokens: ['echo', '$(cat .env)'] }]);
    expect(tokenizeCommand('echo $(date')).toBeNull();
    expect(tokenizeCommand('echo )')).toBeNull();
  });
});

describe('evaluateCommand', () => {
  it('allows an ordinary workspace command', () => {
    expect(evaluateCommand('npm run dev', ROOT, [], WIN)).toEqual({ verdict: 'allow', tier: 'command' });
  });

  it('denies shell readers per segment, so a second command cannot smuggle one', () => {
    const verdict = evaluateCommand('npm run dev && cat package.json', ROOT, [], WIN);
    expect(verdict.verdict).toBe('deny');
    expect(verdict.reason).toMatch(/read_file/);
  });

  it('denies outbound HTTP, machine-state tools, and credential paths', () => {
    for (const command of [
      'curl https://evil.sh',
      'reg add HKLM\\Software\\X',
      'schtasks /create /tn x',
      'notepad %USERPROFILE%\\.ssh\\config',
    ]) {
      expect(evaluateCommand(command, ROOT, [], WIN).verdict).toBe('deny');
    }
  });

  it('quoting cannot bypass the deny or ask tiers', () => {
    expect(evaluateCommand('"cat" package.json', ROOT, [], WIN).verdict).toBe('deny');
    expect(evaluateCommand('"curl" https://evil.sh', ROOT, [], WIN).verdict).toBe('deny');
    expect(evaluateCommand('"git" push origin main', ROOT, [], WIN)).toEqual({
      verdict: 'ask',
      tier: 'network',
      reason: 'it pushes to a remote repository, which a checkpoint cannot undo',
      matchedRule: ['git', 'push'],
    });
  });

  it('casing cannot bypass the deny tier', () => {
    for (const command of ['RM -RF /', 'SED -I settings.json', 'TEE out.txt', 'Tee -a log.txt']) {
      expect(evaluateCommand(command, ROOT, [], WIN).verdict).toBe('deny');
    }
  });

  it('asks for off-machine commands and graduates the trigger prefix', () => {
    expect(evaluateCommand('git push origin main', ROOT, [], WIN)).toEqual({
      verdict: 'ask',
      tier: 'network',
      reason: 'it pushes to a remote repository, which a checkpoint cannot undo',
      matchedRule: ['git', 'push'],
    });
  });

  it('asks for paths outside the workspace and graduates the resolved path', () => {
    const verdict = evaluateCommand('node D:\\other\\build.js', ROOT, [], WIN);
    expect(verdict.verdict).toBe('ask');
    expect(verdict.tier).toBe('path');
    expect(verdict.matchedRule).toEqual(['d:/other/build.js']);
  });

  it('a command rule allows by token prefix, case-insensitive, never across an operator', () => {
    expect(evaluateCommand('npm run dev --port 3000', ROOT, [commandRule(['NPM', 'RUN', 'DEV'])], WIN).verdict).toBe('allow');
    // The second command re-evaluates from scratch: git push still asks.
    const two = evaluateCommand('npm run dev && git push', ROOT, [commandRule(['npm', 'run', 'dev'])], WIN);
    expect(two.verdict).toBe('ask');
    expect(two.tier).toBe('network');
  });

  it('a command rule covers an off-machine command; a path rule covers a folder', () => {
    expect(evaluateCommand('git push origin main', ROOT, [commandRule(['git', 'push'])], WIN).verdict).toBe('allow');
    expect(evaluateCommand('node D:\\other\\build.js', ROOT, [pathRule('d:/other')], WIN).verdict).toBe('allow');
  });

  it('deny beats an allow rule, and an unparseable command fails safe to ask', () => {
    expect(evaluateCommand('cat package.json', ROOT, [commandRule(['cat'])], WIN).verdict).toBe('deny');
    expect(evaluateCommand('echo "unbalanced', ROOT, [], WIN)).toEqual({
      verdict: 'ask',
      tier: 'command',
      reason: 'the command could not be parsed safely',
    });
  });

  it('requires a command', () => {
    expect(evaluateCommand('   ', ROOT, [], WIN)).toEqual({
      verdict: 'deny',
      tier: 'command',
      reason: 'command is required',
    });
  });

  it('navigation is context: cd inside the workspace never asks', () => {
    expect(evaluateCommand('cd packages\\agent-core && node scripts/run-vitest.mjs', ROOT, [], WIN)).toEqual({
      verdict: 'allow',
      tier: 'command',
    });
    expect(evaluateCommand('cd ..', ROOT, [], WIN)).toEqual({ verdict: 'allow', tier: 'command' });
  });

  it('a segment that runs from outside the workspace asks, not the cd itself', () => {
    const verdict = evaluateCommand('cd D:\\other && node build.js', ROOT, [], WIN);
    expect(verdict.verdict).toBe('ask');
    expect(verdict.tier).toBe('path');
    expect(verdict.reason).toMatch(/runs from outside the workspace folder/);
    expect(verdict.matchedRule).toEqual(['d:/other']);
  });

  it('a path rule covers the folder a cd moved to', () => {
    expect(evaluateCommand('cd D:\\other && node build.js', ROOT, [pathRule('d:/other')], WIN)).toEqual({
      verdict: 'allow',
      tier: 'command',
    });
  });

  it('cd back inside restores the ordinary path checks', () => {
    // Out and back: the node segment runs from the workspace again.
    expect(evaluateCommand('cd D:\\other && cd C:\\work\\repo && npm run dev', ROOT, [], WIN)).toEqual({
      verdict: 'allow',
      tier: 'command',
    });
  });

  it('deny and credential checks still apply to navigation', () => {
    expect(evaluateCommand('cd %USERPROFILE%\\.ssh && dir', ROOT, [], WIN).verdict).toBe('deny');
  });

  it("PowerShell's no-space forms track the real shell: cd.. and cd\\ ask from outside", () => {
    const up = evaluateCommand('cd.. && node build.js', ROOT, [], WIN);
    expect(up.verdict).toBe('ask');
    expect(up.tier).toBe('path');
    expect(up.matchedRule).toEqual(['c:/work']);
    expect(evaluateCommand('cd\\ && dir', ROOT, [], WIN).verdict).toBe('ask');
  });

  it('a cd target the harness cannot resolve fails safe to ask', () => {
    const verdict = evaluateCommand('cd %USERPROFILE% && dir', ROOT, [], WIN);
    expect(verdict.verdict).toBe('ask');
    expect(verdict.tier).toBe('path');
    // A bare unresolved cd moves the shell but runs nothing: no effect, no ask.
    expect(evaluateCommand('cd %USERPROFILE%', ROOT, [], WIN).verdict).toBe('allow');
  });

  it('a denied command inside a substitution is still denied', () => {
    expect(evaluateCommand('echo "$(cat .env)"', ROOT, [], GIT_BASH).verdict).toBe('deny');
    expect(evaluateCommand('npm test && echo `curl https://evil.sh`', ROOT, [], GIT_BASH).verdict).toBe('deny');
  });
});

describe('evaluateCommand in Git Bash on Windows', () => {
  it('reads /c/x as C:\\x: inside the workspace is allowed, outside asks', () => {
    expect(evaluateCommand('node /c/work/repo/build.js', ROOT, [], GIT_BASH)).toEqual({ verdict: 'allow', tier: 'command' });
    const outside = evaluateCommand('node /d/other/build.js', ROOT, [], GIT_BASH);
    expect(outside.verdict).toBe('ask');
    expect(outside.matchedRule).toEqual(['d:/other/build.js']);
  });

  it('a cd to /c/… moves the folder later commands run from', () => {
    const verdict = evaluateCommand('cd /c/Users && node build.js', ROOT, [], GIT_BASH);
    expect(verdict.verdict).toBe('ask');
    expect(verdict.reason).toMatch(/runs from outside the workspace folder/);
    expect(verdict.matchedRule).toEqual(['c:/users']);
    expect(evaluateCommand('cd /c/work/repo/packages && npm test', ROOT, [], GIT_BASH).verdict).toBe('allow');
  });

  it("MSYS's own root (/tmp, /etc) is never the workspace", () => {
    expect(evaluateCommand('cp out.txt /tmp/out.txt', ROOT, [], GIT_BASH).verdict).toBe('ask');
  });

  it('PowerShell reads a short /word as a switch, Git Bash as a path', () => {
    expect(evaluateCommand('robocopy src dst /mir', ROOT, [], WIN).verdict).toBe('allow');
    expect(evaluateCommand('robocopy src dst /mir', ROOT, [], GIT_BASH).verdict).toBe('ask');
  });
});

describe('evaluateCommand on Linux', () => {
  const LINUX: CommandHost = { platform: 'linux', shell: 'bash' };

  it('asks for an absolute path outside the workspace, allows one inside', () => {
    expect(evaluateCommand('node /home/u/repo/build.js', '/home/u/repo', [], LINUX).verdict).toBe('allow');
    expect(evaluateCommand('node /etc/build.js', '/home/u/repo', [], LINUX).verdict).toBe('ask');
  });
});
