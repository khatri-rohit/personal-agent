import { describe, expect, it } from 'vitest';

import { resolveShell, shellArgs, type ShellFacts } from '../shell';

function facts(platform: NodeJS.Platform, env: Record<string, string>, files: string[]): ShellFacts {
  const present = new Set(files.map((file) => file.toLowerCase()));
  return { platform, env, exists: (file) => present.has(file.toLowerCase()) };
}

describe('resolveShell on Windows', () => {
  it('finds Git Bash from git.exe on PATH (Git\\cmd)', () => {
    const shell = resolveShell(
      facts('win32', { Path: 'C:\\Windows\\System32;D:\\Tools\\Git\\cmd' }, [
        'D:\\Tools\\Git\\cmd\\git.exe',
        'D:\\Tools\\Git\\bin\\bash.exe',
      ]),
    );
    expect(shell).toEqual({ kind: 'bash', file: 'D:\\Tools\\Git\\bin\\bash.exe' });
  });

  it('finds Git Bash in the standard install folder when git is not on PATH', () => {
    const shell = resolveShell(
      facts('win32', { PATH: 'C:\\Windows\\System32', ProgramFiles: 'C:\\Program Files' }, [
        'C:\\Program Files\\Git\\bin\\bash.exe',
      ]),
    );
    expect(shell).toEqual({ kind: 'bash', file: 'C:\\Program Files\\Git\\bin\\bash.exe' });
  });

  it("never takes WSL's bash.exe on PATH", () => {
    const shell = resolveShell(
      facts('win32', { PATH: 'C:\\Windows\\System32', SystemRoot: 'C:\\Windows' }, [
        'C:\\Windows\\System32\\bash.exe',
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ]),
    );
    expect(shell).toEqual({
      kind: 'powershell',
      file: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    });
  });

  it('falls back to PowerShell, never cmd.exe', () => {
    expect(resolveShell(facts('win32', {}, [])).kind).toBe('powershell');
  });
});

describe('resolveShell on Unix', () => {
  it('takes bash from PATH', () => {
    expect(resolveShell(facts('linux', { PATH: '/usr/local/bin:/usr/bin' }, ['/usr/bin/bash']))).toEqual({
      kind: 'bash',
      file: '/usr/bin/bash',
    });
  });

  it('falls back to /bin/sh where there is no bash', () => {
    expect(resolveShell(facts('linux', { PATH: '/usr/bin' }, []))).toEqual({ kind: 'sh', file: '/bin/sh' });
  });
});

describe('shellArgs', () => {
  it('passes the command to bash and sh as one argument', () => {
    expect(shellArgs({ kind: 'bash', file: 'bash' }, "echo 'a b'")).toEqual(['-c', "echo 'a b'"]);
  });

  it('encodes the command for PowerShell so its quoting cannot mangle it', () => {
    const args = shellArgs({ kind: 'powershell', file: 'powershell.exe' }, 'Write-Output "a b"');
    expect(args.slice(0, -1)).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand']);
    expect(Buffer.from(args.at(-1)!, 'base64').toString('utf16le')).toBe('Write-Output "a b"');
  });
});
