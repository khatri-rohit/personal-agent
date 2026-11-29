import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { ApprovalRequest, ApprovalRule, ApprovalScope } from '@agent/agent-models';
import { workspaceRootKey } from '@agent/agent-models';

import { writeFileAtomic } from '../platform/atomic-write';

/**
 * The one writer of graduated allow rules. "Always allow" persists to
 * AGENT_HOME/allowlists/<key>.json — outside the workspace, because
 * edit_file can write the workspace and must not be able to edit its own
 * permissions. "Allow this session" stays in memory. Core never reads the
 * file: it reads the live `rules()` accessor, so a rule granted at a prompt
 * governs the next spawn in the same run.
 */
export class ApprovalStore {
  readonly home: string;

  /** Persistent rules per workspace key, loaded once (the file is the seed). */
  private persistent = new Map<string, ApprovalRule[]>();
  /** Session rules per workspace key: this process only. */
  private session = new Map<string, ApprovalRule[]>();

  constructor(home: string) {
    this.home = home;
  }

  /** Live rules for a workspace: session first, then persistent. */
  rules(workspaceRoot: string): readonly ApprovalRule[] {
    const key = fileKey(workspaceRoot);
    return [...(this.session.get(key) ?? []), ...(this.persistent.get(key) ?? [])];
  }

  /** Read the workspace's allowlist into memory; idempotent per workspace. */
  async load(workspaceRoot: string): Promise<void> {
    const key = fileKey(workspaceRoot);
    if (this.persistent.has(key)) return;
    let rules: ApprovalRule[] = [];
    try {
      rules = parseAllowlist(JSON.parse(await readFile(this.filePath(key), 'utf8')));
    } catch (error) {
      // A missing file is the first-run norm; anything else keeps the run
      // asking (safe), with the reason on the console.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          '[approvals] allowlist read failed:',
          error instanceof Error ? error.message : error,
        );
      }
    }
    this.persistent.set(key, rules);
  }

  /**
   * Graduate the rule an ask matched. Only "allow this session" and
   * "always allow" write anything; deny and allow-once change no rule.
   */
  async graduate(
    request: ApprovalRequest,
    scope: ApprovalScope,
    workspaceRoot: string,
  ): Promise<void> {
    const rule = ruleFrom(request);
    if (!rule) return;
    // Network asks cap at session scope (approval.ts): no path may ever
    // write a persistent rule for one. Pinned here at the write seam.
    if (request.kind === 'network' && scope === 'persistent') return;
    const key = fileKey(workspaceRoot);
    await this.load(workspaceRoot);
    if (scope === 'session') {
      const list = this.session.get(key) ?? [];
      if (!hasRule(list, rule)) {
        const next: ApprovalRule[] = [...list, { ...rule, scope: 'session' }];
        this.session.set(key, next);
      }
      return;
    }
    const list = this.persistent.get(key) ?? [];
    if (hasRule(list, rule)) return;
    const next: ApprovalRule[] = [...list, { ...rule, scope: 'persistent' }];
    this.persistent.set(key, next);
    await mkdir(path.dirname(this.filePath(key)), { recursive: true });
    await writeFileAtomic(this.filePath(key), `${JSON.stringify({ rules: next }, null, 2)}\n`);
  }

  private filePath(key: string): string {
    return path.join(this.home, 'allowlists', `${key}.json`);
  }
}

/** Stable file name for a workspace (same derivation as memory workspaces). */
function fileKey(workspaceRoot: string): string {
  return createHash('sha256').update(workspaceRootKey(workspaceRoot)).digest('hex').slice(0, 24);
}

/** A rule body without its scope — what an ask's matched prefix graduates. */
type RuleBody = { kind: 'command'; tokens: string[] } | { kind: 'path'; pathPrefix: string };

/** The rule an ask's matched prefix graduates, or null when it graduates nothing. */
function ruleFrom(request: ApprovalRequest): RuleBody | null {
  const matched = request.matchedRule;
  if (!matched || matched.length === 0) return null;
  if (request.kind === 'path') return { kind: 'path', pathPrefix: matched[0] };
  return { kind: 'command', tokens: [...matched] };
}

function hasRule(rules: readonly ApprovalRule[], rule: RuleBody): boolean {
  return rules.some((existing) => sameRule(existing, rule));
}

function sameRule(existing: ApprovalRule, rule: RuleBody): boolean {
  if (existing.kind !== rule.kind) return false;
  if (existing.kind === 'command' && rule.kind === 'command') {
    return (
      existing.tokens.length === rule.tokens.length &&
      existing.tokens.every((token, i) => token.toLowerCase() === rule.tokens[i]?.toLowerCase())
    );
  }
  if (existing.kind === 'path' && rule.kind === 'path') {
    return existing.pathPrefix.toLowerCase() === rule.pathPrefix.toLowerCase();
  }
  return false;
}

/** Parse an allowlist file's body; malformed entries are skipped, not fatal. */
function parseAllowlist(raw: unknown): ApprovalRule[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as { rules?: unknown }).rules;
  if (!Array.isArray(list)) return [];
  const rules: ApprovalRule[] = [];
  for (const item of list) {
    const rule = parseRule(item);
    if (rule) rules.push(rule);
  }
  return rules;
}

function parseRule(item: unknown): ApprovalRule | null {
  if (!item || typeof item !== 'object') return null;
  const value = item as Record<string, unknown>;
  if (value.kind === 'command' && Array.isArray(value.tokens)) {
    const tokens = value.tokens.filter(
      (token): token is string => typeof token === 'string' && token.trim().length > 0,
    );
    if (tokens.length > 0) return { kind: 'command', tokens, scope: 'persistent' };
    return null;
  }
  if (
    value.kind === 'path' &&
    typeof value.pathPrefix === 'string' &&
    value.pathPrefix.trim().length > 0
  ) {
    return { kind: 'path', pathPrefix: value.pathPrefix, scope: 'persistent' };
  }
  return null;
}
