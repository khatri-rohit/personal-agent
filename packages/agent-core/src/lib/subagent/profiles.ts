import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { normalizeNewlines, type ModelRole, type SubagentThoroughness } from '@agent/agent-models';

import type { ProfileThinking } from '../system1/effort';
import { getSkill } from '../tools/skills/catalog';
import { advisorProfile } from './profiles/advisor';
import { exploreProfile } from './profiles/explore';
import { reviewProfile } from './profiles/review';
import {
  RESEARCH_LIMITS,
  type SubagentContext,
  type SubagentLimits,
  type SubagentProfile,
} from './types';

/**
 * Built-in specialists. Writes stay with the parent (one writer, many
 * readers): no profile edits files or runs commands, and planning stays in
 * the parent, which is the only agent that holds the conversation.
 */
const BUILTIN_PROFILES: SubagentProfile[] = [
  exploreProfile,
  reviewProfile,
  advisorProfile,
];

let userRoot: string | null = null;
let knownTools: Set<string> | null = null;
let cachedUser: SubagentProfile[] | null = null;
/** File names + mtimes of the agents folder when `cachedUser` was built. */
let cachedSignature = '';
const warnings: string[] = [];

/**
 * Host sets the user agents folder ($AGENT_HOME/agents) and the tool names
 * that exist, so user profiles naming unknown tools are rejected at load.
 */
export function configureSubagentRoot(
  root: string | null,
  toolNames: string[],
): void {
  userRoot = root ? path.resolve(root) : null;
  knownTools = new Set(toolNames);
  cachedUser = null;
}

/** Problems found while loading user agents (unknown tools, bad fields). */
export function subagentProfileWarnings(): string[] {
  listSubagentProfiles();
  return [...warnings];
}

function frontmatter(raw: string): {
  fields: Map<string, string>;
  body: string;
} {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r/g, '');
  const fields = new Map<string, string>();
  if (!text.startsWith('---')) return { fields, body: text.trim() };
  const end = text.indexOf('\n---', 3);
  if (end < 0) return { fields, body: text.trim() };
  for (const line of text.slice(3, end).split('\n')) {
    const match = line.match(/^([A-Za-z][\w-]*)\s*:\s*(.*)$/);
    if (match)
      fields.set(
        match[1]!.toLowerCase(),
        match[2]!.trim().replace(/^['"]|['"]$/g, ''),
      );
  }
  return { fields, body: text.slice(end + 4).trim() };
}

const ROLES: ModelRole[] = ['main', 'fast', 'strong'];
const THINKING: ProfileThinking[] = ['off', 'default', 'high', 'max'];
const EFFORTS: SubagentThoroughness[] = ['quick', 'medium', 'thorough'];
const USER_CONTEXTS: SubagentContext[] = ['none', 'diff'];

function parseUserProfile(file: string, raw: string): SubagentProfile | string {
  const { fields, body } = frontmatter(raw);
  const name = (fields.get('name') ?? path.basename(file, '.md'))
    .trim()
    .toLowerCase();
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(name))
    return `${file}: invalid name "${name}"`;
  const description = fields.get('description')?.trim();
  if (!description) return `${file}: description is required`;
  if (!body) return `${file}: prompt body is empty`;
  const role = (fields.get('model') ?? 'main') as ModelRole;
  if (!ROLES.includes(role))
    return `${file}: model must be one of ${ROLES.join(', ')}`;
  const thinking = (fields.get('thinking') ?? 'default') as ProfileThinking;
  if (!THINKING.includes(thinking))
    return `${file}: thinking must be one of ${THINKING.join(', ')}`;
  // The work budget a brief that names none gets: medium, like the built-in
  // profiles, so a user agent never runs on the 450-call ceiling by default.
  // `maxTurns` below still caps it from above.
  const effort = (fields.get('effort') ?? 'medium') as SubagentThoroughness;
  if (!EFFORTS.includes(effort))
    return `${file}: effort must be one of ${EFFORTS.join(', ')}`;
  const context = (fields.get('context') ?? 'none') as SubagentContext;
  if (!USER_CONTEXTS.includes(context))
    return `${file}: context must be none or diff`;
  const tools = (fields.get('tools') ?? 'glob, grep, read_file, recall')
    .split(',')
    .map((tool) => tool.trim())
    .filter(Boolean);
  const unknown = knownTools
    ? tools.filter((tool) => !knownTools!.has(tool))
    : [];
  if (unknown.length > 0) return `${file}: unknown tools ${unknown.join(', ')}`;
  const skills = (fields.get('skills') ?? '')
    .split(',')
    .map((skill) => skill.trim())
    .filter(Boolean);
  const turns = Number(fields.get('maxturns') ?? RESEARCH_LIMITS.maxIterations);
  const limits: SubagentLimits = {
    ...RESEARCH_LIMITS,
    maxIterations:
      Number.isFinite(turns) && turns > 0
        ? Math.min(Math.floor(turns), RESEARCH_LIMITS.maxIterations)
        : RESEARCH_LIMITS.maxIterations,
  };
  return {
    name,
    description,
    modelRole: role,
    thinking,
    tools,
    limits,
    defaultThoroughness: effort,
    context,
    rules: fields.get('rules') === 'true' || context === 'diff',
    report: fields.get('report') !== 'false',
    skills,
    inheritPickedSkills: fields.get('inheritpickedskills') === 'true',
    prompt: body,
    source: 'user',
  };
}

/** Cheap change detector: adding, removing, or editing an agent file reloads. */
function folderSignature(root: string): { files: string[]; signature: string } {
  let files: string[] = [];
  try {
    files = readdirSync(root).filter((file) => file.endsWith('.md'));
  } catch {
    return { files: [], signature: '' };
  }
  const signature = files
    .map((file) => {
      try {
        return `${file}:${statSync(path.join(root, file)).mtimeMs}`;
      } catch {
        return file;
      }
    })
    .sort()
    .join('|');
  return { files, signature };
}

function userProfiles(): SubagentProfile[] {
  const current = userRoot
    ? folderSignature(userRoot)
    : { files: [], signature: '' };
  if (cachedUser && current.signature === cachedSignature) return cachedUser;
  cachedSignature = current.signature;
  warnings.length = 0;
  cachedUser = [];
  if (!userRoot) return cachedUser;
  const files = current.files;
  const builtinNames = new Set(BUILTIN_PROFILES.map((profile) => profile.name));
  for (const file of files) {
    let raw: string;
    try {
      raw = normalizeNewlines(readFileSync(path.join(userRoot, file), 'utf8'));
    } catch {
      continue;
    }
    const parsed = parseUserProfile(file, raw);
    if (typeof parsed === 'string') {
      warnings.push(parsed);
    } else if (builtinNames.has(parsed.name)) {
      warnings.push(`${file}: "${parsed.name}" is a built-in profile name`);
    } else {
      cachedUser.push(parsed);
    }
  }
  return cachedUser;
}

/**
 * Bound skills that do not exist are dropped with a warning (startup log via
 * subagentProfileWarnings), never silently at spawn.
 */
function withKnownSkills(profile: SubagentProfile): SubagentProfile {
  const missing = profile.skills.filter((name) => !getSkill(name));
  if (missing.length === 0) return profile;
  const note = `${profile.name}: unknown skills ${missing.join(', ')} (dropped)`;
  if (!warnings.includes(note)) warnings.push(note);
  return {
    ...profile,
    skills: profile.skills.filter((name) => getSkill(name)),
  };
}

export function listSubagentProfiles(): SubagentProfile[] {
  return [...BUILTIN_PROFILES, ...userProfiles()].map(withKnownSkills);
}

export function getSubagentProfile(name: string): SubagentProfile | undefined {
  const key = name.trim().toLowerCase();
  return listSubagentProfiles().find((profile) => profile.name === key);
}
