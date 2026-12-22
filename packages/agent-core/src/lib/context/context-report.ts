/** The context meter: what each part of the prompt costs, measured at assembly and after each turn. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import {
  compactionMarks,
  type ContextBudget,
  type ContextReport,
} from '@agent/agent-models';

import {
  charsToTokens,
  estimatePromptTokens,
} from '../model/estimate-prompt-tokens';
import type { ToolRegistry } from '../tools/types';

/** The text blocks of the prompt that are not conversation; '' when a block has nothing to say. */
export type PromptText = {
  system: string;
  skills: string;
  memory: string;
  rules: string;
  plan: string;
  /** What stands for compacted turns, without the task record. */
  compacted: string;
  /** The task record carried from earlier runs; sent in one message with `compacted`. */
  record: string;
  situation: string;
  lastRun: string;
};

/** The layers a turn changes; every other layer keeps its size from assembly. */
const LIVE_LAYER_IDS = new Set(['conversation', 'skills_loaded']);

const textTokens = (content: string): number =>
  estimatePromptTokens([{ role: 'system', content }]);
const layerOf = (content: string): number =>
  content ? textTokens(content) : 0;

/** The meter's reading at assembly: one layer per part of the prompt. */
export function measureContext(input: {
  budget: ContextBudget;
  tools: ToolRegistry;
  text: PromptText;
  conversation: ChatCompletionMessageParam[];
  stubbedToolResults: number;
}): ContextReport {
  const { budget, text, conversation } = input;
  const layers = [
    { id: 'system', label: 'System', tokens: layerOf(text.system) },
    {
      id: 'tools',
      label: 'Tools',
      tokens: estimatePromptTokens([], input.tools.definitions),
    },
    {
      id: 'skills_catalog',
      label: 'Skill catalog',
      tokens: layerOf(text.skills),
    },
    { id: 'memory', label: 'Memory', tokens: layerOf(text.memory) },
    { id: 'rules', label: 'Rules', tokens: layerOf(text.rules) },
    { id: 'plan', label: 'Plan', tokens: layerOf(text.plan) },
    {
      id: 'brief',
      label: 'Thread brief',
      tokens: text.compacted || text.record ? textTokens(text.compacted) : 0,
    },
    {
      id: 'record',
      label: 'Task record (earlier runs)',
      tokens: charsToTokens(text.record.length),
    },
    {
      id: 'situation',
      label: 'Situation and evidence',
      tokens: layerOf(text.situation),
    },
    { id: 'last_run', label: 'Last run', tokens: layerOf(text.lastRun) },
    ...liveLayers(conversation, estimatePromptTokens(conversation)),
  ];
  const occupiedTokens = sumTokens(layers);
  return {
    budget,
    layers,
    occupiedTokens,
    stubbedToolResults: input.stubbedToolResults,
    needsCompaction: occupiedTokens > compactionMarks(budget).at,
  };
}

/**
 * The reading after a model turn. The other layers keep their size from
 * assembly; the total is the provider's own count when it sent one.
 */
export function refreshContextReport(
  report: ContextReport,
  messages: ChatCompletionMessageParam[],
  tools: ToolRegistry,
  usage?: { promptTokens: number },
): ContextReport {
  const fixed = report.layers.filter((layer) => !LIVE_LAYER_IDS.has(layer.id));
  const occupiedTokens =
    usage?.promptTokens ?? estimatePromptTokens(messages, tools.definitions);
  return {
    ...report,
    layers: [
      ...fixed,
      ...liveLayers(messages, occupiedTokens - sumTokens(fixed)),
    ],
    occupiedTokens,
    needsCompaction: occupiedTokens > compactionMarks(report.budget).at,
  };
}

function liveLayers(
  messages: ChatCompletionMessageParam[],
  tokens: number,
): ContextReport['layers'] {
  const skillsLoaded = loadedSkillTokens(messages);
  return [
    {
      id: 'conversation',
      label: 'Conversation',
      tokens: Math.max(0, tokens - skillsLoaded),
    },
    { id: 'skills_loaded', label: 'Loaded skills', tokens: skillsLoaded },
  ];
}

function sumTokens(layers: ContextReport['layers']): number {
  return layers.reduce((sum, layer) => sum + layer.tokens, 0);
}

function loadedSkillTokens(messages: ChatCompletionMessageParam[]): number {
  const loads = new Set<string>();
  let chars = 0;
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const call of message.tool_calls ?? []) {
        if (call.type === 'function' && call.function.name === 'load_skill')
          loads.add(call.id);
      }
    } else if (message.role === 'tool' && loads.has(message.tool_call_id)) {
      chars += String(message.content ?? '').length;
    }
  }
  return charsToTokens(chars);
}
