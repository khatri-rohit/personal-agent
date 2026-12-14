import { describe, expect, it } from 'vitest';

import { broadFolderReason } from '../broad-folder';

describe('broadFolderReason', () => {
  it('refuses a drive, the home folder and its parents, and system folders', () => {
    for (const root of ['C:\\', 'd:\\', 'C:\\Users\\Ann', 'c:\\users\\ann\\', 'C:\\Users', 'C:\\Windows\\System32', 'C:\\Program Files\\x']) {
      expect(broadFolderReason(root, 'C:\\Users\\Ann', 'win32'), root).not.toBeNull();
    }
    for (const root of ['/', '/home', '/home/ann', '/etc', '/etc/ssh', '/usr', '/var']) {
      expect(broadFolderReason(root, '/home/ann', 'linux'), root).not.toBeNull();
    }
  });

  it('allows projects', () => {
    for (const root of ['C:\\Users\\Ann\\code\\app', 'D:\\02 Rohit\\repos', 'C:\\Users\\Annabel']) {
      expect(broadFolderReason(root, 'C:\\Users\\Ann', 'win32'), root).toBeNull();
    }
    for (const root of ['/home/ann/app', '/srv/app', '/var/folders/x/app', '/opt/app', '/home/annabel']) {
      expect(broadFolderReason(root, '/home/ann', 'linux'), root).toBeNull();
    }
  });
});
