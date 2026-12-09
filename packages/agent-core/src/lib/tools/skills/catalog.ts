import { AsyncLocalStorage } from 'node:async_hooks';
import {
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  type Dirent,
  type Stats,
} from 'node:fs';
import path from 'node:path';

import { normalizeNewlines } from '@agent/agent-models';
import { parse as parseYaml } from 'yaml';

import type { Skill, SkillMetadata } from '../types';

/**
 * Where skills come from, and who wins a name.
 *
 * Roots, in precedence order:
 * - builtin: the folder that ships with the harness, named by the host.
 * - user: the host's process roots, in order (`~/.agents/skills`, then
 *   `$AGENT_HOME/skills`). A later user root wins a name over earlier user
 *   roots and over builtin: your own packs are yours to override with.
 * - workspace: a bound folder's `.agents/skills`, overlaid per run. A
 *   workspace pack only adds names no other root has; it never replaces a
 *   builtin or user pack. An opened repo must not silently change the
 *   procedures you (or a sub-agent profile) rely on.
 *
 * Every root is trusted as-is: whatever sits in these folders is loadable.
 * Packs that break the Agent Skills spec are listed with a reason, never loaded.
 */

export type SkillScope = 'builtin' | 'user' | 'workspace';

export type SkillRoot = {
  scope: SkillScope;
  path: string;
  /** Stable label for this root (`agent-home`, `agents`, …). Defaults to the scope. */
  id?: string;
};

export type SkillIssue = 'invalid' | 'conflict';

export type SkillCatalogEntry = SkillMetadata & {
  folder: string;
  source: SkillScope;
  /** Id of the root the folder sits in. */
  root: string;
  issue?: SkillIssue;
  /** Why the pack is invalid or shadowed. */
  reason?: string;
};

/** A loadable skill plus where it came from. `dir` is the pack's folder. */
export type CatalogSkill = Skill & { scope: SkillScope; root: string; dir: string };

/** Agent Skills spec: name is 1–64 chars, lowercase / digits / hyphens. */
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;
/** A SKILL.md above this is not prompt text; it is listed invalid and never read. */
export const SKILL_FILE_MAX_BYTES = 1024 * 1024;
/**
 * The largest instructions body a pack may have. A loaded body enters the
 * transcript whole and stays, so a pack over this is listed invalid instead
 * of being cut. Packs keep long detail in their own files (`references/`).
 */
export const SKILL_BODY_MAX_CHARS = 100_000;
const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function isSpecSkillName(name: string): boolean {
  return (
    name.length >= 1 &&
    name.length <= SKILL_NAME_MAX &&
    SKILL_NAME_RE.test(name)
  );
}

type ResolvedRoot = Required<SkillRoot>;

type Assembled = {
  byName: Map<string, CatalogSkill>;
  loadable: CatalogSkill[];
  listings: SkillCatalogEntry[];
};

type SkillContext = {
  extra: ResolvedRoot[];
  /** Set for a run: the catalog is read once and held until the run ends. */
  freeze: boolean;
  frozen?: Assembled;
};

let configuredRoots: ResolvedRoot[] | null = null;
const context = new AsyncLocalStorage<SkillContext>();

function resolveRoot(root: SkillRoot): ResolvedRoot {
  return {
    scope: root.scope,
    path: path.resolve(root.path),
    id: root.id ?? root.scope,
  };
}

/** Bound-folder packs: `<workspace>/.agents/skills`. Empty when unbound (Home). */
export function extraSkillRoots(workspaceRoot?: string): SkillRoot[] {
  if (!workspaceRoot) return [];
  return [
    {
      scope: 'workspace',
      id: 'workspace',
      path: path.join(workspaceRoot, '.agents', 'skills'),
    },
  ];
}

/**
 * The shared ecosystem root (`~/.agents/skills`, where `npx skills add -g`
 * and other agents install) and this harness's own `$AGENT_HOME/skills`
 * (hand-written packs). Lowest to highest.
 */
export function standardUserSkillRoots(
  agentHome: string,
  homedir: string,
): SkillRoot[] {
  return [
    { scope: 'user', id: 'agents', path: path.join(homedir, '.agents', 'skills') },
    { scope: 'user', id: 'agent-home', path: path.join(agentHome, 'skills') },
  ];
}

/**
 * Overlay `extra` for this call and its async work. Empty `extra` keeps the
 * current overlay. `freeze` (a run) reads the catalog once and serves that
 * snapshot to every lookup inside, so a pack edited mid-run cannot change
 * the catalog, a pin, or a skill card halfway through.
 */
export function runWithSkillRoots<T>(
  extra: SkillRoot[],
  fn: () => T,
  options: { freeze?: boolean } = {},
): T {
  const current = context.getStore();
  const freeze = options.freeze === true;
  if (extra.length === 0 && !freeze) return fn();
  if (extra.length === 0 && current?.freeze) return fn();
  return context.run(
    {
      extra: extra.length > 0 ? extra.map(resolveRoot) : (current?.extra ?? []),
      freeze: freeze || current?.freeze === true,
    },
    fn,
  );
}

/** Path identity for de-duplication (symlinks resolved, case-folded on Windows). */
function rootIdentity(root: string): string {
  let real = root;
  try {
    real = realpathSync.native(root);
  } catch {
    /* missing root: compare the resolved path */
  }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

/**
 * Process roots, then the overlay. A folder reachable through two roots
 * (a workspace bound at `~`, so its `.agents/skills` is the user root) is
 * read once, under the first (higher-trust) root that names it.
 */
function roots(): ResolvedRoot[] {
  const base = configuredRoots ?? [];
  const extra = context.getStore()?.extra ?? [];
  const seen = new Set<string>();
  const out: ResolvedRoot[] = [];
  for (const root of [...base, ...extra]) {
    const key = rootIdentity(root.path);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(root);
  }
  return out;
}

/** `null` clears every root (tests): core never searches for skills, the host names each folder. */
export function configureSkillRoots(next: SkillRoot[] | null): void {
  const resolved = next ? next.map(resolveRoot) : null;
  // Hosts call this on every request; only a real change drops the cache.
  if (JSON.stringify(resolved) === JSON.stringify(configuredRoots)) return;
  configuredRoots = resolved;
  cache = null;
}

/** Drop the cached catalog (after the host writes or removes a pack). */
export function invalidateSkillCatalog(): void {
  cache = null;
}

export type ParsedSkill = {
  name: string;
  description: string;
  instructions: string;
  /** Why the frontmatter could not be read, when it could not. */
  error?: string;
};

export function parseSkillMarkdown(
  raw: string,
  fallbackName: string,
): ParsedSkill {
  const trimmed = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const end = trimmed.startsWith('---') ? trimmed.indexOf('\n---', 3) : -1;
  if (end < 0) {
    return {
      name: fallbackName,
      description: '',
      instructions: trimmed.trim(),
      error: 'no --- frontmatter block',
    };
  }
  const fm = trimmed.slice(3, end);
  const body = trimmed.slice(end + 4).trim();
  let name = fallbackName;
  let description = '';
  try {
    const data: unknown = parseYaml(fm);
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const rec = data as Record<string, unknown>;
      if (typeof rec.name === 'string' && rec.name.trim()) {
        name = rec.name.trim();
      }
      if (typeof rec.description === 'string' && rec.description.trim()) {
        description = rec.description.trim();
      }
    } else {
      return { name, description, instructions: body, error: 'frontmatter is not a YAML map' };
    }
  } catch {
    // Strict YAML rejects common hand-written slips, most often an unquoted
    // ": " inside a description. Other harnesses still load those packs, so read the two fields we need
    // line by line before calling the pack invalid.
    const loose = looseFrontmatter(fm);
    if (loose.name && loose.description) {
      return { name: loose.name, description: loose.description, instructions: body };
    }
    return { name, description, instructions: body, error: 'frontmatter is not valid YAML' };
  }
  return { name, description, instructions: body };
}

/**
 * Top-level `name:` / `description:` read without YAML: the value runs to
 * the end of the line (outer quotes dropped), or for a `>` / `|` block, the
 * indented lines that follow (folded with spaces, or kept as lines).
 */
function looseFrontmatter(fm: string): { name?: string; description?: string } {
  const lines = fm.split('\n');
  const out: { name?: string; description?: string } = {};
  for (let i = 0; i < lines.length; i++) {
    const match = /^(name|description)\s*:\s*(.*)$/.exec(lines[i] ?? '');
    if (!match) continue;
    const key = match[1] as 'name' | 'description';
    let value = (match[2] ?? '').trim();
    const block = /^([>|])[+-]?$/.exec(value);
    if (block) {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^(\s+\S|\s*$)/.test(lines[i + 1] ?? '')) {
        parts.push((lines[++i] ?? '').trim());
      }
      value = (block[1] === '>' ? parts.join(' ') : parts.join('\n'))
        .replace(/\s+$/, '')
        .trim();
    } else {
      value = value.replace(/^(['"])(.*)\1$/, '$2').trim();
    }
    if (value && out[key] === undefined) out[key] = value;
  }
  return out;
}

/** Why a pack breaks the spec, or null when it is loadable. */
function specReason(folder: string, parsed: ParsedSkill): string | null {
  if (parsed.error) return parsed.error;
  if (!isSpecSkillName(parsed.name)) {
    return `name "${parsed.name}" must be 1–${SKILL_NAME_MAX} lowercase letters, digits and single hyphens`;
  }
  if (parsed.name !== folder) {
    return `name "${parsed.name}" must match its folder "${folder}"`;
  }
  if (parsed.description.length < 1) return 'description is missing';
  if (parsed.description.length > SKILL_DESCRIPTION_MAX) {
    return `description is over ${SKILL_DESCRIPTION_MAX} characters`;
  }
  if (parsed.instructions.length > SKILL_BODY_MAX_CHARS) {
    return `instructions are over ${SKILL_BODY_MAX_CHARS.toLocaleString('en-US')} characters; move detail into files the skill links to`;
  }
  return null;
}

type ScannedFolder = { folder: string; file: string; stat: Stats };

/**
 * Skill folders in one root: directories, and symlinks or junctions that
 * point at one (how shared installers often place packs). A folder without
 * a SKILL.md is not a skill and is skipped.
 */
function scanRoot(root: string): ScannedFolder[] {
  let entries: Dirent[] = [];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: ScannedFolder[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const dir = path.join(root, entry.name);
    if (!entry.isDirectory()) {
      if (!entry.isSymbolicLink()) continue;
      try {
        if (!statSync(dir).isDirectory()) continue;
      } catch {
        continue; // broken link
      }
    }
    const file = path.join(dir, 'SKILL.md');
    try {
      const stat = statSync(file);
      if (!stat.isFile()) continue;
      out.push({ folder: entry.name, file, stat });
    } catch {
      continue;
    }
  }
  return out;
}

type RawListing = {
  folder: string;
  root: ResolvedRoot;
  skill: Skill;
  reason: string | null;
};

function readListing(root: ResolvedRoot, scanned: ScannedFolder): RawListing {
  const empty = { name: scanned.folder, description: '', instructions: '' };
  if (scanned.stat.size > SKILL_FILE_MAX_BYTES) {
    return {
      folder: scanned.folder,
      root,
      skill: empty,
      reason: `SKILL.md is larger than ${Math.round(SKILL_FILE_MAX_BYTES / 1024)} KB`,
    };
  }
  let raw: string;
  try {
    raw = normalizeNewlines(readFileSync(scanned.file, 'utf8'));
  } catch {
    return { folder: scanned.folder, root, skill: empty, reason: 'SKILL.md could not be read' };
  }
  const parsed = parseSkillMarkdown(raw, scanned.folder);
  return {
    folder: scanned.folder,
    root,
    reason: specReason(scanned.folder, parsed),
    skill: {
      name: parsed.name,
      description: parsed.description,
      instructions: parsed.instructions,
    },
  };
}

function nameKey(name: string): string {
  return name.toLowerCase();
}

function assembleFrom(
  rows: RawListing[],
): Assembled {
  // Pass 1: builtin and user roots, in order; a later root wins a name.
  const winner = new Map<string, RawListing>();
  for (const row of rows) {
    if (row.reason || row.root.scope === 'workspace') continue;
    winner.set(nameKey(row.skill.name), row);
  }
  // Pass 2: workspace roots add only names nobody else has.
  for (const row of rows) {
    if (row.reason || row.root.scope !== 'workspace') continue;
    const key = nameKey(row.skill.name);
    if (!winner.has(key)) winner.set(key, row);
  }

  const listings: SkillCatalogEntry[] = rows.map((row) => {
    const base = {
      name: row.skill.name,
      description: row.skill.description,
      folder: row.folder,
      source: row.root.scope,
      root: row.root.id,
    };
    if (row.reason) return { ...base, issue: 'invalid' as const, reason: row.reason };
    const won = winner.get(nameKey(row.skill.name));
    if (won !== row && won) {
      return {
        ...base,
        issue: 'conflict' as const,
        reason:
          row.root.scope === 'workspace'
            ? `workspace packs cannot replace the ${won.root.scope} pack "${won.skill.name}"`
            : `replaced by the ${won.root.scope} pack in ${won.root.id}`,
      };
    }
    return base;
  });
  listings.sort(
    (a, b) => a.name.localeCompare(b.name) || a.root.localeCompare(b.root),
  );

  const loadable = [...winner.values()]
    .map(
      (row): CatalogSkill => ({
        ...row.skill,
        scope: row.root.scope,
        root: row.root.id,
        dir: path.join(row.root.path, row.folder),
      }),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    byName: new Map(loadable.map((skill) => [nameKey(skill.name), skill])),
    loadable,
    listings,
  };
}

/**
 * The catalog is cheap to validate and costly to rebuild: one readdir and
 * one stat per pack decide whether anything changed (folder set, SKILL.md
 * size, mtime or ctime); only then are files read and YAML parsed.
 */
/** One entry per root set (Home, each bound workspace), so threads do not evict each other. */
const CACHE_MAX_ROOT_SETS = 16;
let cache: Map<string, { key: string; value: Assembled }> | null = null;

function buildCatalog(): Assembled {
  const resolved = roots();
  const rootsKey = resolved
    .map((root) => `${root.scope}|${root.id}|${root.path}`)
    .join('\n');
  const scans = resolved.map((root) => ({ root, scanned: scanRoot(root.path) }));
  const key = scans
    .map(({ scanned }) =>
      scanned
        .map(
          ({ folder, stat }) =>
            `${folder}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
        )
        .join('\n'),
    )
    .join('\n\n');
  cache ??= new Map();
  const hit = cache.get(rootsKey);
  if (hit && hit.key === key) {
    // Refresh recency.
    cache.delete(rootsKey);
    cache.set(rootsKey, hit);
    return hit.value;
  }
  const rows = scans.flatMap(({ root, scanned }) =>
    scanned.map((item) => readListing(root, item)),
  );
  const value = assembleFrom(rows);
  cache.delete(rootsKey);
  cache.set(rootsKey, { key, value });
  while (cache.size > CACHE_MAX_ROOT_SETS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return value;
}

function current(): Assembled {
  const store = context.getStore();
  if (store?.freeze) {
    store.frozen ??= buildCatalog();
    return store.frozen;
  }
  return buildCatalog();
}

function catalog(): CatalogSkill[] {
  return current().loadable;
}

export function listSkills(): SkillMetadata[] {
  return catalog().map(({ name, description }) => ({ name, description }));
}

/**
 * Raw SKILL.md for `folder`. With `rootId`, only that root is read (so the
 * text matches the listing the caller showed); without it, the
 * highest-precedence root that has the folder.
 */
export function readSkillFile(folder: string, rootId?: string): string | null {
  if (
    !folder ||
    folder === '.' ||
    folder.includes('..') ||
    folder.includes('/') ||
    folder.includes('\\') ||
    folder.includes('\0')
  ) {
    return null;
  }
  const candidates = [...roots()]
    .reverse()
    .filter((root) => rootId === undefined || root.id === rootId);
  for (const root of candidates) {
    const file = path.join(root.path, folder, 'SKILL.md');
    const rel = path.relative(root.path, file);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    try {
      if (statSync(file).size > SKILL_FILE_MAX_BYTES) return null;
      return normalizeNewlines(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
  }
  return null;
}

export function getSkill(name: string): CatalogSkill | undefined {
  const key = name.trim().toLowerCase();
  if (!key) return undefined;
  return current().byName.get(key);
}

/** Catalog lines are for matching, not reading; the body loads on demand. */
const CATALOG_DESCRIPTION_MAX_CHARS = 200;

export function formatSkillsCatalog(skills: SkillMetadata[]): string {
  const lines =
    skills.length === 0
      ? '- (none)'
      : skills
          .map((skill) => {
            const description =
              skill.description.length > CATALOG_DESCRIPTION_MAX_CHARS
                ? `${skill.description.slice(0, CATALOG_DESCRIPTION_MAX_CHARS)}…`
                : skill.description;
            return `- ${skill.name}: ${description}`;
          })
          .join('\n');
  return [
    '# Skills',
    'Catalog of procedure packs (name + description).',
    'Load one with load_skill (exact name) when its description matches what you are about to do. Most tasks need none.',
    'A loaded skill stays in the conversation; do not load it again. It lists its files; open one with load_skill and file when its instructions point to it. Loading does not approve steps or add tools.',
    '',
    lines,
  ].join('\n');
}

export function listSkillCatalogs(): {
  builtin: SkillCatalogEntry[];
  user: SkillCatalogEntry[];
  workspace: SkillCatalogEntry[];
} {
  const listings = current().listings;
  return {
    builtin: listings.filter((entry) => entry.source === 'builtin'),
    user: listings.filter((entry) => entry.source === 'user'),
    workspace: listings.filter((entry) => entry.source === 'workspace'),
  };
}
