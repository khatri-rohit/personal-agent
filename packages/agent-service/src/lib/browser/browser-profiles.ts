/**
 * Discovers Chrome profiles that have the Playwright browser extension installed.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The Playwright Extension in the Chrome Web Store. */
export const EXTENSION_ID = 'mmlmfjhmonkocbjadbfplnigmagldckm';

const BROWSERS = ['chrome', 'msedge'] as const;
export type BrowserName = (typeof BROWSERS)[number];

export type BrowserProfile = {
  browser: BrowserName;
  directory: string;
};

export type FoundProfile = BrowserProfile & {
  name: string;
  lastUsed: boolean;
  problem: 'turned_off' | 'too_old' | null;
};

/** The first extension version that speaks the helper's protocol. */
export const EXTENSION_MIN_VERSION = '0.7.0';

export function isBrowserProfile(value: unknown): value is BrowserProfile {
  const { browser, directory } = (value ?? {}) as Record<string, unknown>;
  return (
    BROWSERS.some((name) => name === browser) &&
    typeof directory === 'string' &&
    directory !== ''
  );
}

function dataFolder(browser: BrowserName): string {
  const home = os.homedir();
  const chrome = browser === 'chrome';
  switch (process.platform) {
    case 'win32':
      return path.join(
        process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'),
        ...(chrome ? ['Google', 'Chrome'] : ['Microsoft', 'Edge']),
        'User Data',
      );
    case 'darwin':
      return path.join(
        home,
        'Library',
        'Application Support',
        ...(chrome ? ['Google', 'Chrome'] : ['Microsoft Edge']),
      );
    default:
      return path.join(
        process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'),
        chrome ? 'google-chrome' : 'microsoft-edge',
      );
  }
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

type LocalState = {
  profile?: {
    last_used?: unknown;
    info_cache?: Record<string, { name?: unknown } | undefined>;
  };
};

type ExtensionRecord = {
  disable_reasons?: unknown;
  manifest?: { version?: unknown };
};

function extensionRecord(profileFolder: string): ExtensionRecord {
  for (const file of ['Preferences', 'Secure Preferences']) {
    const { extensions } = (readJson(path.join(profileFolder, file)) ?? {}) as {
      extensions?: { settings?: Record<string, ExtensionRecord | undefined> };
    };
    const record = extensions?.settings?.[EXTENSION_ID];
    if (record) return record;
  }
  return {};
}

function isOlder(version: string, than: string): boolean {
  const [a, b] = [version, than].map((text) => text.split('.').map(Number));
  for (let i = 0; i < 3; i++) {
    const difference = (a?.[i] ?? 0) - (b?.[i] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

function problemIn(profileFolder: string): FoundProfile['problem'] {
  const { disable_reasons: reasons, manifest } = extensionRecord(profileFolder);
  if (Array.isArray(reasons) ? reasons.length > 0 : Boolean(reasons)) {
    return 'turned_off';
  }
  return typeof manifest?.version === 'string' &&
    isOlder(manifest.version, EXTENSION_MIN_VERSION)
    ? 'too_old'
    : null;
}

/** The profiles of one browser that have the extension. */
export function profilesWithExtension(
  browser: BrowserName,
  folder = dataFolder(browser),
): FoundProfile[] {
  if (!existsSync(folder)) return [];
  const { profile } = (readJson(path.join(folder, 'Local State')) ??
    {}) as LocalState;
  return readdirSync(folder, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(folder, entry.name, 'Extensions', EXTENSION_ID)),
    )
    .map(({ name: directory }) => {
      const name = profile?.info_cache?.[directory]?.name;
      return {
        browser,
        directory,
        name: typeof name === 'string' && name ? name : directory,
        lastUsed: profile?.last_used === directory,
        problem: problemIn(path.join(folder, directory)),
      };
    });
}

/** Every profile with the extension, the one in use first. */
export function findExtensionProfiles(): FoundProfile[] {
  return BROWSERS.flatMap((browser) => profilesWithExtension(browser)).sort(
    (a, b) => Number(b.lastUsed) - Number(a.lastUsed),
  );
}
