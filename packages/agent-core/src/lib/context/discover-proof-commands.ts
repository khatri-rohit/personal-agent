import { access, readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The checks this folder's own config defines (package.json scripts,
 * Makefile targets, language markers). A hint for the card, not a rule:
 * the model may pick a narrower check. AGENTS.md is not scraped: the model
 * already reads it as project law, and its prose names install, dev and
 * packaging commands too.
 */
export type ProofCatalog = {
  commands: string[];
  /** Where the first command came from (card copy). */
  source: string;
};

export type ProofSources = {
  packageJson?: string;
  makefile?: string;
  cargoToml?: boolean;
  goMod?: boolean;
  pyproject?: boolean;
  pytestIni?: boolean;
};

export const EMPTY_PROOF: ProofCatalog = { commands: [], source: '' };

const PROOF_COMMANDS_MAX = 5;

const SCRIPT_NAMES = new Set(['test', 'lint', 'typecheck', 'type-check', 'check']);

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
    if (!SCRIPT_NAMES.has(name)) continue;
    const command = name === 'test' ? 'npm test' : `npm run ${name}`;
    pushUnique(commands, command, 'package.json', firstSource);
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
    if (found.has(target)) pushUnique(commands, `make ${target}`, 'Makefile', firstSource);
  }
}

function fromMarkers(
  sources: ProofSources,
  commands: string[],
  firstSource: { value: string },
): void {
  if (commands.length > 0) return;
  if (sources.pytestIni || sources.pyproject) {
    pushUnique(commands, 'pytest', sources.pytestIni ? 'pytest.ini' : 'pyproject.toml', firstSource);
  }
  if (sources.cargoToml) pushUnique(commands, 'cargo test', 'Cargo.toml', firstSource);
  if (sources.goMod) pushUnique(commands, 'go test ./...', 'go.mod', firstSource);
}

/** Pure parse of already-read files. Does not run commands. */
export function parseProofCatalog(sources: ProofSources): ProofCatalog {
  const commands: string[] = [];
  const firstSource = { value: '' };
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
  const [packageJson, makefile, cargoToml, goMod, pyproject, pytestIni] =
    await Promise.all([
      readOptional(path.join(root, 'package.json')),
      readOptional(path.join(root, 'Makefile')),
      exists(path.join(root, 'Cargo.toml')),
      exists(path.join(root, 'go.mod')),
      exists(path.join(root, 'pyproject.toml')),
      exists(path.join(root, 'pytest.ini')),
    ]);
  return parseProofCatalog({
    packageJson,
    makefile,
    cargoToml,
    goMod,
    pyproject,
    pytestIni,
  });
}
