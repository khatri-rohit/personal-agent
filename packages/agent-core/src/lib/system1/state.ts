/**
 * Serialize run state snippets fed into System 1 classification.
 */

import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import { userTextOf } from '../context/message-origin';
import type { EffortSignals } from '../policy';

const TASK_MAX = 600;
const STEP_MAX = 300;

function textOf(message: ChatCompletionMessageParam | undefined): string {
  if (!message) return '';
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => ('text' in part && typeof part.text === 'string' ? part.text : '')).join('\n');
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}


export function buildEffortState(input: {
  messages: ChatCompletionMessageParam[];
  
  runStart: number;
  signals: EffortSignals;
  maxIterations?: number;
  mode: string;
}): string {
  const { messages, runStart, signals } = input;

  
  
  let task = '';
  for (let i = Math.min(runStart, messages.length) - 1; i >= 0; i--) {
    const text = userTextOf(messages[i]);
    if (text !== null) {
      task = text;
      break;
    }
  }

  let lastAssistant: ChatCompletionMessageParam | undefined;
  for (let i = messages.length - 1; i >= runStart; i--) {
    if (messages[i]?.role === 'assistant') {
      lastAssistant = messages[i];
      break;
    }
  }
  const toolNames =
    lastAssistant && 'tool_calls' in lastAssistant && lastAssistant.tool_calls
      ? lastAssistant.tool_calls.map((call) => ('function' in call ? call.function.name : 'tool'))
      : [];

  const lines = [
    `Task: ${clip(task, TASK_MAX) || '(none)'}`,
    `Iteration: ${signals.iteration}${input.maxIterations ? ` of up to ${input.maxIterations}` : ''}. Mode: ${input.mode}.`,
    `Last assistant step: ${clip(textOf(lastAssistant), STEP_MAX) || '(tool calls only)'}`,
    `Last tools: ${toolNames.length ? toolNames.join(', ') : 'none'}`,
    `Signals: ${signals.toolError ? 'a tool failed' : 'no tool errors'}; ${signals.wrote ? 'files edited or commands run' : 'no edits or commands'}; ${signals.steering ? 'new instruction to act on' : 'no new instruction'}; ${signals.idleSteps === 0 ? 'new evidence last step' : `${signals.idleSteps} step(s) since the last evidence (edit, passing check or recorded finding)`}.`,
  ];
  return lines.join('\n');
}
