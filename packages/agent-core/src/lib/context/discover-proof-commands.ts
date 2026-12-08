import { access, readFile } from 'node:fs/promises';
import path from 'node:path';

/** Commands this folder named as its check. Empty = heuristic only. */
export type ProofCatalog = {
  commands: string[];
  /** Where the first command came from (card copy). */
  source: string;
};

export type ProofSources = {
  agentsMd?: string;
  projectMd?: string;
  packageJson?: string;
  makefile?: string;
  cargoToml?: boolean;
  goMod?: boolean;
  pyproject?: boolean;
  pytestIni?: boolean;
};

export const EMPTY_PROOF: ProofCatalog = { commands: [], source: '' };

const PROOF_COMMANDS_MAX = 5;

const NAMED_CMD =
  /^(?:make|just|npm|npx|pnpm|yarn|bun|cargo|go|pytest|python|uv|poetry|tox|mvn|gradle|dotnet)\b/i;

const SCRIPT_NAMES = new Set([
  'test',
  'lint',
  'typecheck',
  'type-check',
  'check',
  'build',
]);

const SKIP_SCRIPTS = new Set([
  'start',
  'dev',
  'watch',
  'serve',
  'preview',
]);

const MAKE_TARGETS = ['test', 'check', 'lint', 'typecheck'];

function pushUnique(
  commands: string[],
  command: string,
  source: string,
  firstSource: { value: string },
): void {
  const trimmed = command.trim().replace(/\s+/g, ' ');
  if (!trimmed || commands.includes(trimmed) || commands.length >= PROOF_COMMANDS_MAX) {
    return;
  }
  if (commands.length === 0) firstSource.value = source;
  commands.push(trimmed);
}

function looksLikeCommand(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 2 || trimmed.length > 80) return false;
  if (/\n/.test(trimmed)) return false;
  return NAMED_CMD.test(trimmed);
}

function fromMarkdown(text: string, commands: string[], firstSource: { value: string }, source: string): void {
  if (!text.trim()) return;
  for (const match of text.matchAll(/`([^`\n]{2,80})`/g)) {
    const body = match[1]?.trim() ?? '';
    if (looksLikeCommand(body)) pushUnique(commands, body, source, firstSource);
  }
}

function fromPackageJson(
  raw: string,
  commands: string[],
  firstSource: { value: string },
): void {
  if (!raw.trim()) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  const scripts = (parsed as { scripts?: unknown }).scripts;
  if (scripts === null || typeof scripts !== 'object' || Array.isArray(scripts)) return;
  const names = Object.keys(scripts as Record<string, unknown>);
  for (const name of names) {
    if (SKIP_SCRIPTS.has(name) || !SCRIPT_NAMES.has(name)) continue;
    const command = name === 'test' ? 'npm test' : `npm run ${name}`;
    pushUnique(commands, command, 'scripts', firstSource);
  }
}

function fromMakefile(
  raw: string,
  commands: string[],
  firstSource: { value: string },
): void {
  if (!raw.trim()) return;
  const found = new Set<string>();
  for (const line of raw.split('\n')) {
    const match = /^([A-Za-z0-9_-]+)\s*:/.exec(line);
    const target = match?.[1];
    if (target && MAKE_TARGETS.includes(target)) found.add(target);
  }
  for (const target of MAKE_TARGETS) {
    if (found.has(target)) pushUnique(commands, `make ${target}`, 'makefile', firstSource);
  }
}

function fromMarkers(
  sources: ProofSources,
  commands: string[],
  firstSource: { value: string },
): void {
  if (commands.length > 0) return;
  if (sources.pytestIni || sources.pyproject) {
    pushUnique(commands, 'pytest', 'pytest', firstSource);
  }
  if (sources.cargoToml) pushUnique(commands, 'cargo test', 'cargo', firstSource);
  if (sources.goMod) pushUnique(commands, 'go test ./...', 'go', firstSource);
}

/** Pure parse of already-read files. Does not run commands. */
export function parseProofCatalog(sources: ProofSources): ProofCatalog {
  const commands: string[] = [];
  const firstSource = { value: '' };
  fromMarkdown(sources.agentsMd ?? '', commands, firstSource, 'agents.md');
  fromMarkdown(sources.projectMd ?? '', commands, firstSource, 'agents.md');
  fromPackageJson(sources.packageJson ?? '', commands, firstSource);
  fromMakefile(sources.makefile ?? '', commands, firstSource);
  fromMarkers(sources, commands, firstSource);
  if (commands.length === 0) return EMPTY_PROOF;
  return { commands, source: firstSource.value };
}

async function readOptional(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === 'ENOENT') return '';
    throw error;
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the open folder and name the commands it already uses as a check.
 * Never invents this harness's Nx targets.
 */
export async function discoverProofCommands(
  workspaceRoot: string,
): Promise<ProofCatalog> {
  const root = workspaceRoot;
  const [agentsMd, projectMd, packageJson, makefile, cargoToml, goMod, pyproject, pytestIni] =
    await Promise.all([
      readOptional(path.join(root, 'AGENTS.md')),
      readOptional(path.join(root, 'PROJECT.md')),
      readOptional(path.join(root, 'package.json')),
      readOptional(path.join(root, 'Makefile')),
      exists(path.join(root, 'Cargo.toml')),
      exists(path.join(root, 'go.mod')),
      exists(path.join(root, 'pyproject.toml')),
      exists(path.join(root, 'pytest.ini')),
    ]);
  return parseProofCatalog({
    agentsMd,
    projectMd,
    packageJson,
    makefile,
    cargoToml,
    goMod,
    pyproject,
    pytestIni,
  });
}
