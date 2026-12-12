import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** The Playwright Extension in the Chrome Web Store. */
export const EXTENSION_ID = 'mmlmfjhmonkocbjadbfplnigmagldckm';

/** The browsers the helper can attach to, by the name it knows them. */
const BROWSERS = ['chrome', 'msedge'] as const;
export type BrowserName = (typeof BROWSERS)[number];

/** One browser profile. The helper looks in one profile only, so it must be told which. */
export type BrowserProfile = {
  browser: BrowserName;
  /** The profile's folder, such as `Default` or `Profile 8`. */
  directory: string;
};

export type FoundProfile = BrowserProfile & {
  /** The name the user sees in the browser. */
  name: string;
  /** The profile that was used last in this browser. */
  lastUsed: boolean;
  /** What stops the extension from working there, or null. */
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

/** Where a browser keeps its profiles: the same places the helper looks in. */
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

/** What the browser keeps about one installed extension. */
type ExtensionRecord = {
  disable_reasons?: unknown;
  manifest?: { version?: unknown };
};

/** The extension's own entry in the profile's settings. Nothing else of them is used. */
function extensionRecord(profileFolder: string): ExtensionRecord {
  // Windows and macOS keep it in the second file, Linux in the first.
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

/** Null also when the browser does not say: the connection test decides then. */
function problemIn(profileFolder: string): FoundProfile['problem'] {
  const { disable_reasons: reasons, manifest } = extensionRecord(profileFolder);
  // A list of reasons, or a number in older versions of Chrome.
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
