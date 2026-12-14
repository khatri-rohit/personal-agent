/**
 * Built-in tool catalog and factories that build a run's ToolRegistry from mode, posture, and host tools.
 */

import type { ModeConfig, RunPosture } from '@agent/agent-models';
import { applyPostureToTools } from '@agent/agent-models';

import { offer_choice } from './offer-choice';
import { createDelegateTool } from '../subagent/delegate';
import { listSubagentProfiles } from '../subagent/profiles';
import { recall } from './recall';
import { record_finding } from './record-finding';
import { load_skill } from './skills/load-skill';
import { bindTraitCatalog } from './traits';
import type { Tool, ToolRegistry } from './types';
import { toolPresentInMode } from './types';
import { browserTools } from './browser/tools';
import { webFetchTool, webSearchTool } from './web/tools';
import { diffTool } from './workspace/diff';
import { editFileTool } from './workspace/edit_file';
import { globTool } from './workspace/glob';
import { grepTool } from './workspace/grep';
import { readFileTool } from './workspace/read_file';
import { runTerminalTool } from './workspace/run_terminal';

/** Shipped builtin tools in registry order (delegate rebuilt each call for fresh agent lists). */
export function listTools(): Tool[] {
  return [
    load_skill,
    offer_choice,
    recall,
    record_finding,
    webSearchTool,
    webFetchTool,
    ...browserTools,
    globTool,
    grepTool,
    readFileTool,
    editFileTool,
    runTerminalTool,
    diffTool,
    createDelegateTool(listSubagentProfiles()),
  ];
}

/** Build a name map and OpenAI definitions from a tool list, optional name filter, and posture stripping. */
export function createToolRegistry(
  tools: Tool[],
  allowedTools?: string[],
  posture: RunPosture = 'agent',
): ToolRegistry {
  const named = allowedTools
    ? tools.filter((t) => allowedTools.includes(t.definition.function.name))
    : tools;
  const keep = new Set(
    applyPostureToTools(
      named.map((tool) => tool.definition.function.name),
      posture,
    ),
  );
  const filtered = named.filter((tool) =>
    keep.has(tool.definition.function.name),
  );

  return {
    definitions: filtered.map((t) => t.definition),
    byName: new Map(filtered.map((t) => [t.definition.function.name, t])),
  };
}

/** Tools one run may call: builtins plus host tools, filtered by mode availability and composer flags. */
export function createRunToolset(input: {
  mode: ModeConfig;
  posture: RunPosture;
  webSearch?: boolean;
  browser?: boolean;
  hostTools: Tool[];
  siblingBriefs?: boolean;
}): ToolRegistry {
  const flags = {
    webSearch: input.webSearch !== false,
    browser: input.browser === true,
  };
  const tools = listTools().map((tool) =>
    input.siblingBriefs && tool.definition.function.name === 'delegate'
      ? createDelegateTool(listSubagentProfiles(), { siblingBriefs: true })
      : tool,
  );
  const combined = [...tools, ...input.hostTools].filter((tool) =>
    toolPresentInMode(tool.availability, input.mode.name, flags),
  );
  return createToolRegistry(combined, undefined, input.posture);
}

bindTraitCatalog(listTools);
