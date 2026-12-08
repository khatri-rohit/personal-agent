import { LIVE_STATE_TRAITS } from '../traits';
import type { Tool } from '../types';
import { BOTH_GLOBAL } from '../types';
import {
  formatSkillLoad,
  getSkill,
  listSkills,
  readSkillResource,
} from './catalog';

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
