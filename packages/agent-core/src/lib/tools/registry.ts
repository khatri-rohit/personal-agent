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
import { WEB_SEARCH_TOOLS } from './web/tools';
import { diffTool } from './workspace/diff';
import { editFileTool } from './workspace/edit_file';
import { globTool } from './workspace/glob';
import { grepTool } from './workspace/grep';
import { readFileTool } from './workspace/read_file';
import { runTerminalTool } from './workspace/run_terminal';

/**
 * A source of tools. Built-ins and the sub-agent catalog are the providers.
 * Policy (availability, posture, sub-agent capability intersection) filters
 * the merged list — no provider bypasses createToolRegistry.
 */
export type ToolProvider = {
  id: string;
  tools: () => Tool[];
};

const providers = new Map<string, ToolProvider>([
  [
    'builtin',
    {
      id: 'builtin',
      tools: () => [
        load_skill,
        offer_choice,
        recall,
        record_finding,
        ...WEB_SEARCH_TOOLS,
        globTool,
        grepTool,
        readFileTool,
        editFileTool,
        runTerminalTool,
        diffTool,
      ],
    },
  ],
  [
    'subagents',
    // Rebuilt per call so user agents loaded after startup show in the schema.
    {
      id: 'subagents',
      tools: () => [createDelegateTool(listSubagentProfiles())],
    },
  ],
]);

/** Add or replace a provider. First provider to claim a tool name wins. */
export function registerToolProvider(provider: ToolProvider): void {
  providers.set(provider.id, provider);
}

/** Every tool from every provider, de-duplicated by name. */
export function listTools(): Tool[] {
  const byName = new Map<string, Tool>();
  for (const provider of providers.values()) {
    for (const tool of provider.tools()) {
      const name = tool.definition.function.name;
      if (!byName.has(name)) byName.set(name, tool);
    }
  }
  return [...byName.values()];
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
 * The tools one run may call: every provider's tools plus the host's own
 * (plan, memory), narrowed by each Tool's `availability` and the posture.
 * `webSearch === false` drops Tools whose presence is `optional`.
 */
export function createRunToolset(input: {
  mode: ModeConfig;
  posture: RunPosture;
  webSearch?: boolean;
  hostTools: Tool[];
  /** flags.siblingBriefs: `delegate` describes overlapping paths as named to siblings, not refused. */
  siblingBriefs?: boolean;
}): ToolRegistry {
  const webSearch = input.webSearch !== false;
  const tools = listTools().map((tool) =>
    input.siblingBriefs && tool.definition.function.name === 'delegate'
      ? createDelegateTool(listSubagentProfiles(), { siblingBriefs: true })
      : tool,
  );
  const combined = [...tools, ...input.hostTools].filter((tool) =>
    toolPresentInMode(tool.availability, input.mode.name, webSearch),
  );
  return createToolRegistry(combined, undefined, input.posture);
}

bindTraitCatalog(listTools);
