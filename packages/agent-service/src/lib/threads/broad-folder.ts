import path from 'node:path';

const WINDOWS_SYSTEM = ['Windows', 'Program Files', 'Program Files (x86)', 'ProgramData'];
const POSIX_SYSTEM = ['/bin', '/boot', '/dev', '/etc', '/lib', '/proc', '/sbin', '/sys', '/usr/bin', '/usr/lib', '/System', '/Library'];
/** Refused themselves; a folder inside may be a project (macOS keeps temporary folders under /var). */
const POSIX_SHARED = ['/opt', '/private', '/tmp', '/usr', '/usr/local', '/var'];

/**
 * Why `root` is too broad to be a workspace, or null. A workspace run
 * snapshots its whole folder and may edit anything in it, so the user's home
 * (`.ssh` included), a drive root and the system's folders never are one.
 */
export function broadFolderReason(root: string, homedir: string, platform: NodeJS.Platform = process.platform): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const norm = (value: string) => (platform === 'win32' ? p.resolve(value).toLowerCase() : p.resolve(value));
  const within = (child: string, parent: string) => {
    const relative = p.relative(norm(parent), norm(child));
    return relative === '' || (relative !== '..' && !relative.startsWith(`..${p.sep}`) && !p.isAbsolute(relative));
  };
  const drive = p.parse(p.resolve(root)).root;
  if (norm(root) === norm(drive)) return 'a whole drive';
  // The home folder, or one that contains it (C:\Users, /home).
  if (within(homedir, root)) return 'your home folder';
  const system = platform === 'win32' ? WINDOWS_SYSTEM.map((name) => p.join(drive, name)) : POSIX_SYSTEM;
  if (system.some((folder) => within(root, folder))) return 'a system folder';
  if (platform !== 'win32' && POSIX_SHARED.includes(norm(root))) return 'a system folder';
  return null;
}
