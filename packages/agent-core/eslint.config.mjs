import { packageConfig } from '../../eslint.config.mjs';

/**
 * The folders of `src/lib`, lowest first. A folder may import from the folders
 * above it in this list, never from the ones below: `tools/` does not know the
 * loop, and the loop does not know sub-agents. A new folder gets a line here.
 * Tests may import anything.
 */
const LAYERS = [
  'shared', // text helpers
  'policy', // the numbers and rules of every harness decision
  'model', // the model client and its streaming protocol
  'skills', // the skill catalog
  'memory', // the memory gate
  'agents', // sub-agent profiles (data, not the runner)
  'tools', // what the model can call
  'state', // task state, read from trace events
  'prompts', // system prompt text
  'context', // what the model sees: assembly, residency, compaction
  'system1', // the optional local scorer
  'events', // emitter and trace sink
  'loop', // one run: model turn, tools, limits, finish
  'run', // active runs and their pending prompts
  'subagent', // child runs, started through a run manager
];

const layers = LAYERS.slice(0, -1).map((layer, index) => ({
  files: [`src/lib/${layer}/**/*.ts`],
  ignores: ['**/__tests__/**'],
  patterns: [
    {
      regex: `^(\\.\\./)+(${LAYERS.slice(index + 1).join('|')})/`,
      message: `"${layer}" is a lower layer. Move the shared code down, or pass it in (see LAYERS in packages/agent-core/eslint.config.mjs).`,
    },
  ],
}));

export default packageConfig(import.meta.dirname, { layers });
