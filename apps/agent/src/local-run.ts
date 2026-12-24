/** Isolated in-process run: same loop pieces as the API, no agent home or threads. */
import {
  type AgentEvent,
  type ModeConfig,
  type ModelPrice,
  type ProviderId,
  type RunPosture,
  type TraceEvent,
} from '@agent/agent-models';
import {
  RunManager,
  assembleContext,
  configureSkillRoots,
  createInMemoryPlanStore,
  createPlanTools,
  createRunToolset,
  discoverProofCommands,
  extraSkillRoots,
  loadWorkspaceRules,
  runWithSkillRoots,
  type AgentLimits,
  type CapacityGate,
  type ModelCallFn,
  type RunEnd,
} from '@agent/agent-core';
import { resolveContextBudget } from '@agent/agent-service';

const runs = new RunManager();

/**
 * One run outside the API through the pieces the API uses: the mode's tool
 * set, context assembly, and RunManager (lifecycle, events, outcome). The
 * thread is the one query; plans live in memory and memory files are not
 * read or written, so local runs never touch the real agent home.
 * Skills follow the same rule: built-ins plus the workspace's
 * `.agents/skills`, never `~/.agents/skills` or `$AGENT_HOME/skills`, so a
 * local run gives the same result on any machine.
 */
export async function runLocally(input: {
  query: string;
  mode: ModeConfig;
  posture: RunPosture;
  model: string;
  provider?: ProviderId;
  price?: ModelPrice;
  capacity?: CapacityGate;
  modelCall: ModelCallFn;
  skillsDir: string | null;
  workspaceRoot?: string;
  limits?: AgentLimits;
  trace?: (event: TraceEvent) => void;
  onEvent?: (event: AgentEvent) => void;
}): Promise<RunEnd> {
  const { mode, posture, workspaceRoot } = input;
  const planStore = createInMemoryPlanStore('local');
  const tools = createRunToolset({
    mode,
    posture,
    hostTools: createPlanTools(planStore),
  });
  const rules = workspaceRoot
    ? await loadWorkspaceRules(workspaceRoot)
    : { agentsMd: '', project: '' };
  const proof = workspaceRoot
    ? await discoverProofCommands(workspaceRoot)
    : undefined;
  configureSkillRoots(input.skillsDir ? [{ scope: 'builtin', id: 'builtin', path: input.skillsDir }] : []);
  const skillRoots = extraSkillRoots(workspaceRoot);
  const plan = await planStore.read();
  const { budget } = await resolveContextBudget(
    input.model,
    input.provider ?? 'cloud',
    'default',
  );
  const { messages, report } = runWithSkillRoots(skillRoots, () =>
    assembleContext(
      {
        tools,
        memory: {
          user: '',
          notes: '',
          ...(rules.agentsMd ? { agentsMd: rules.agentsMd } : {}),
          ...(rules.project ? { project: rules.project } : {}),
        },
        snapshot: null,
        plan,
        envelopes: [
          {
            v: 1,
            seq: 1,
            ts: new Date().toISOString(),
            threadId: 'local',
            runId: null,
            record: { role: 'user', content: input.query },
          },
        ],
        mode: mode.name,
        posture,
      },
      budget,
    ),
  );

  const claimed = runs.claim(`local-${Date.now()}`);
  if (!claimed.ok) throw new Error('local run could not claim its thread');
  const { runId } = claimed.claim;
  claimed.claim.start({
    model: input.model,
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.price ? { price: input.price } : {}),
    ...(input.capacity ? { capacity: input.capacity } : {}),
    mode: mode.name,
    posture,
    messages,
    tools,
    modelCall: input.modelCall,
    limits: input.limits ?? mode.limits,
    estimatedPromptTokens: report.occupiedTokens,
    contextReport: report,
    contextBudget: report.budget,
    readPlan: () => planStore.read(),
    ...(workspaceRoot ? { workspaceRoot } : {}),
    ...(proof && proof.commands.length > 0 ? { proof } : {}),
    ...(skillRoots.length > 0 ? { skillRoots } : {}),
    ...(input.trace ? { trace: input.trace } : {}),
  });

  const onEvent = (event: AgentEvent) => {
    if (event.type === 'choice.requested') {
      const first = event.options[0];
      console.log(
        `[auto-choice] ${event.question} → ${first?.label ?? 'skip'}`,
      );
      queueMicrotask(() =>
        runs.resolveChoice(
          runId,
          event.choiceId,
          first ? { optionIds: [first.id] } : { skipped: true },
        ),
      );
    }
    input.onEvent?.(event);
  };
  const subscription = runs.subscribe(runId, 0, onEvent);
  for (const event of subscription?.replay ?? []) onEvent(event);
  const end = await runs.wait(runId);
  subscription?.unsubscribe();
  return end;
}
