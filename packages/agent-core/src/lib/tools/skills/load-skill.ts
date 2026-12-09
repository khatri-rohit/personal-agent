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

import { LIVE_STATE_TRAITS } from '../traits';
import type { Tool } from '../types';
import { BOTH_GLOBAL } from '../types';
import {
  getSkill,
  listSkills,
  SKILL_FILE_MAX_BYTES,
  type CatalogSkill,
} from './catalog';

/** Files listed after a loaded body, so the model knows what it can open. */
const SKILL_FILES_MAX = 50;
/** One read of a pack file returns at most this; longer files page with `offset`. */
export const SKILL_FILE_PAGE_CHARS = 20_000;
const SKILL_FILES_MAX_DEPTH = 4;

/**
 * The pack's other files (relative paths with `/`, sizes), SKILL.md
 * excluded. Hidden entries and `node_modules` are skipped; symlinks are not
 * followed, so the listing never reaches outside the folder.
 */
function skillFiles(skill: CatalogSkill): { path: string; bytes: number }[] {
  const out: { path: string; bytes: number }[] = [];
  const walk = (dir: string, rel: string, depth: number): void => {
    if (out.length >= SKILL_FILES_MAX || depth > SKILL_FILES_MAX_DEPTH) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= SKILL_FILES_MAX) return;
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(childPath, childRel, depth + 1);
      } else if (entry.isFile() && childRel !== 'SKILL.md') {
        try {
          out.push({ path: childRel, bytes: statSync(childPath).size });
        } catch {
          /* vanished while listing */
        }
      }
    }
  };
  walk(skill.dir, '', 0);
  return out;
}

function formatBytes(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * What `load_skill` returns for a pack: its whole instructions body, then
 * the files it can open. Nothing is cut; the body enters the transcript
 * once and stays.
 */
function formatSkillLoad(skill: CatalogSkill): string {
  const files = skillFiles(skill);
  if (files.length === 0) return skill.instructions;
  return [
    skill.instructions,
    '',
    '---',
    `Files in this skill (open one with load_skill { skill_name: "${skill.name}", file }):`,
    ...files.map((file) => `- ${file.path} (${formatBytes(file.bytes)})`),
  ].join('\n');
}

/**
 * One file of a pack, jailed to its folder: no absolute paths, no `..`, no
 * symlink out, text only. Pages at `SKILL_FILE_PAGE_CHARS` with `offset`.
 */
function readSkillResource(skill: CatalogSkill, file: string, offset = 0): string {
  const wanted = file.trim().replace(/\\/g, '/');
  if (!wanted || wanted.includes('\0') || path.isAbsolute(wanted) || /^[a-zA-Z]:/.test(wanted)) {
    return `Error: "${file}" is not a path inside the ${skill.name} skill.`;
  }
  let real: string;
  let realDir: string;
  try {
    realDir = realpathSync.native(skill.dir);
    real = realpathSync.native(path.resolve(skill.dir, wanted));
  } catch {
    return `Error: ${skill.name} has no file "${wanted}".`;
  }
  const rel = path.relative(realDir, real);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return `Error: "${file}" is not a path inside the ${skill.name} skill.`;
  }
  let stat: Stats;
  try {
    stat = statSync(real);
  } catch {
    return `Error: ${skill.name} has no file "${wanted}".`;
  }
  if (!stat.isFile()) return `Error: "${wanted}" is a folder, not a file.`;
  if (stat.size > SKILL_FILE_MAX_BYTES) {
    return `Error: "${wanted}" is larger than ${Math.round(SKILL_FILE_MAX_BYTES / 1024)} KB.`;
  }
  let text: string;
  try {
    text = normalizeNewlines(readFileSync(real, 'utf8'));
  } catch {
    return `Error: "${wanted}" could not be read.`;
  }
  if (text.includes('\0')) return `Error: "${wanted}" is a binary file.`;
  const start = Math.max(0, Math.floor(offset));
  if (start >= text.length && text.length > 0) {
    return `Error: offset ${start} is past the end of "${wanted}" (${text.length} chars).`;
  }
  const end = start + SKILL_FILE_PAGE_CHARS;
  if (start === 0 && text.length <= SKILL_FILE_PAGE_CHARS) return text;
  return `${text.slice(start, end)}${
    end < text.length ? `\n\n(more: load_skill with file "${wanted}" and offset=${end}; ${text.length} chars in all)` : ''
  }`;
}

/** What a load_skill call asks for: a skill's instructions (`file` unset) or one of its files. */
export type SkillLoad = { name: string; file?: string };

export function skillLoadFromArgs(raw: string | undefined): SkillLoad | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { skill_name?: unknown; file?: unknown };
    if (!parsed || typeof parsed !== 'object') return undefined;
    const name = typeof parsed.skill_name === 'string' ? parsed.skill_name.trim() : '';
    if (!name) return undefined;
    const file = typeof parsed.file === 'string' && parsed.file.trim() ? parsed.file.trim() : undefined;
    return file ? { name, file } : { name };
  } catch {
    return undefined;
  }
}

/** A load_skill result that holds the skill's instructions (not a miss, an error, a pointer or a card). */
export function isSkillBody(content: string): boolean {
  return !/^(Skill not found|Error:|\((unchanged|skill card|stub|evicted)\b)/.test(content);
}

/**
 * Whether the prompt already holds `name`'s instructions: a load_skill
 * result for it that is still whole. A folded or evicted load does not
 * count, so the model can load the skill again.
 */
export function skillBodyInPrompt(
  messages: ReadonlyArray<{ role: string; content?: unknown; tool_calls?: unknown; tool_call_id?: string }>,
  name: string,
): boolean {
  const key = name.trim().toLowerCase();
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    for (const call of message.tool_calls as Array<{ id: string; function?: { name: string; arguments: string } }>) {
      if (call.function?.name !== 'load_skill') continue;
      const load = skillLoadFromArgs(call.function.arguments);
      if (load && !load.file && load.name.toLowerCase() === key) ids.add(call.id);
    }
  }
  if (ids.size === 0) return false;
  return messages.some(
    (message) =>
      message.role === 'tool' &&
      ids.has(message.tool_call_id ?? '') &&
      typeof message.content === 'string' &&
      isSkillBody(message.content),
  );
}

/** The answer to a load of a skill whose body is already in the conversation. */
export function skillAlreadyLoadedNote(name: string): string {
  return `(unchanged) The ${name} skill is already loaded above in this conversation; its instructions are unchanged. Follow them from there.`;
}

export const load_skill: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'load_skill',
      description:
        "Load a skill's full instructions from the catalog, or one file of that skill (pass file). Built-in tools work without a skill.",
      parameters: {
        type: 'object',
        properties: {
          skill_name: {
            type: 'string',
            description: 'Exact skill name from the skills catalog',
          },
          file: {
            type: 'string',
            description:
              "Optional: a file of the skill, as listed after its instructions (for example references/guide.md).",
          },
          offset: {
            type: 'integer',
            description: 'Optional: char offset to continue a long file from.',
          },
        },
        required: ['skill_name'],
        additionalProperties: false,
      },
    },
  },
  availability: BOTH_GLOBAL,
  traits: LIVE_STATE_TRAITS,
  guidance: {
    whenToUse: [
      'A catalog skill matches the user intent and it is not already loaded or attached in this conversation.',
      "A loaded skill's instructions point to one of its files and you need it now.",
    ],
    whenNotToUse: [
      'Do not load a skill that is already loaded or attached above.',
      'Do not load a skill instead of calling a built-in tool.',
      'Do not load a skill for small talk or a one-line factual answer.',
      'Do not use offer_choice to decide which skill to load.',
    ],
    usage: [
      'Pass skill_name exactly as listed in the skills catalog.',
      'Follow the loaded steps; they do not grant extra tools or bypass the path jail.',
    ],
  },
  stage: 'skill',
  execute: async (args) => {
    const name = String(args.skill_name ?? '').trim();
    const skill = getSkill(name);
    if (!skill) {
      const available = listSkills()
        .map((item) => item.name)
        .join(', ');
      return `Skill not found. Available skills: ${available || '(none)'}`;
    }
    if (typeof args.file === 'string' && args.file.trim()) {
      const offset = typeof args.offset === 'number' ? args.offset : 0;
      return readSkillResource(skill, args.file, offset);
    }
    return formatSkillLoad(skill);
  },
};
