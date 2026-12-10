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

/** Built-in tools. Availability, posture, and child intersection filter later. */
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
    // Rebuilt per call so user agents loaded after startup show in the schema.
    createDelegateTool(listSubagentProfiles()),
  ];
}

/**
 * Build a ToolRegistry from a list of tools.
 * `allowedTools` is an explicit name filter (tests, a host override).
 * Production runs use `createRunToolset`, which filters by `Tool.availability`.
 * Ask posture strips workspace write/exec even if those names were still on
 * the list.
 */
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

/**
 * The tools one run may call: built-ins plus the host's own (plan, memory),
 * narrowed by each Tool's `availability` and the posture.
 * `webSearch === false` drops Tools whose presence is `optional`.
 * `browser === true` is required for Tools whose presence is `browser`.
 */
export function createRunToolset(input: {
  mode: ModeConfig;
  posture: RunPosture;
  webSearch?: boolean;
  browser?: boolean;
  hostTools: Tool[];
  /** flags.siblingBriefs: `delegate` describes overlapping paths as named to siblings, not refused. */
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
