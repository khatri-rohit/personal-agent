import { describe, expect, it } from 'vitest';

import { HOME_MODE, WORKSPACE_MODE } from '@agent/agent-models';

import { createMemoryTool } from '../memory';
import { createInMemoryPlanStore, createPlanTools } from '../plan';
import { createReadThreadTool } from '../read-thread';
import { createRunToolset } from '../registry';
import { createSessionSearchTool } from '../session-search';
import type { Tool } from '../types';

function names(tools: { byName: Map<string, Tool> }): string[] {
  return [...tools.byName.keys()];
}

function hostTools(): Tool[] {
  return [
    ...createPlanTools(createInMemoryPlanStore('t1')),
    createSessionSearchTool(async () => []),
    createReadThreadTool({ read: async () => null }),
    createMemoryTool({
      read: async () => ({ user: '', notes: '' }),
      apply: async () => ({ id: 'op' }),
      stage: async () => ({ id: 'op' }),
      source: () => ({ threadId: 't1', seq: 1 }),
    }),
  ];
}

describe('createRunToolset availability', () => {
  it('Home globals omit workspace tools; optional web_search follows the flag', () => {
    const off = createRunToolset({
      mode: HOME_MODE,
      posture: 'agent',
      webSearch: false,
      hostTools: hostTools(),
    });
    expect(names(off)).toEqual([
      'load_skill',
      'offer_choice',
      'recall',
      'record_finding',
      'web_fetch',
      'plan',
      'todo',
      'session_search',
      'read_thread',
      'memory',
    ]);
    const on = createRunToolset({
      mode: HOME_MODE,
      posture: 'agent',
      webSearch: true,
      hostTools: hostTools(),
    });
    expect(names(on)).toEqual([
      'load_skill',
      'offer_choice',
      'recall',
      'record_finding',
      'web_search',
      'web_fetch',
      'plan',
      'todo',
      'session_search',
      'read_thread',
      'memory',
    ]);
  });

  it('Workspace globals add folder tools and delegate; Ask strips edit and terminal', () => {
    const agent = createRunToolset({
      mode: WORKSPACE_MODE,
      posture: 'agent',
      webSearch: false,
      hostTools: hostTools(),
    });
    expect(names(agent)).toEqual([
      'load_skill',
      'offer_choice',
      'recall',
      'record_finding',
      'web_fetch',
      'glob',
      'grep',
      'read_file',
      'edit_file',
      'run_terminal',
      'diff',
      'delegate',
      'plan',
      'todo',
      'session_search',
      'read_thread',
      'memory',
    ]);
    const ask = createRunToolset({
      mode: WORKSPACE_MODE,
      posture: 'ask',
      webSearch: false,
      hostTools: hostTools(),
    });
    expect(names(ask)).not.toContain('edit_file');
    expect(names(ask)).not.toContain('run_terminal');
    expect(names(ask)).toContain('read_file');
    expect(names(ask)).toContain('delegate');
  });

  it('browser tools follow the flag in both modes and stay off by default', () => {
    const homeOff = createRunToolset({
      mode: HOME_MODE,
      posture: 'agent',
      webSearch: false,
      hostTools: hostTools(),
    });
    expect(names(homeOff)).not.toContain('browser_snapshot');
    const homeOn = createRunToolset({
      mode: HOME_MODE,
      posture: 'agent',
      webSearch: false,
      browser: true,
      hostTools: hostTools(),
    });
    expect(names(homeOn)).toContain('browser_snapshot');
    expect(names(homeOn)).not.toContain('browser_console_messages');
    const workspaceOn = createRunToolset({
      mode: WORKSPACE_MODE,
      posture: 'agent',
      webSearch: false,
      browser: true,
      hostTools: hostTools(),
    });
    expect(names(workspaceOn)).toContain('browser_snapshot');
    expect(names(workspaceOn)).toContain('browser_console_messages');
  });
});
