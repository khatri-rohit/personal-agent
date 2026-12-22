/**
 * Harness behaviour switches and build identity. Resolved once per run, recorded
 * on `run_start`, never flipped mid-run.
 */

export type HarnessVersion = { sha: string; dirty: string | null };

export type HarnessFlags = {
  outcomeCards: boolean;
  promptTiers: boolean;
  harnessNotes: boolean;
  compactHomePrompt: boolean;
  situationCard: boolean;
  effortEscalation: boolean;
  stopCheck: boolean;
  sectionedSummary: boolean;
  learningLoop: boolean;
  stateCard: boolean;
  carryWholeReads: boolean;
  windowGuard: boolean;
  childStatusAtLimit: boolean;
  siblingBriefs: boolean;
  resumeBudget: boolean;
  /** The model has the `plan` and `todo` tools. The three below need it. */
  planTools: boolean;
  /** The harness card repeats the goal and the open steps. */
  planCard: boolean;
  /** Every list written in a run is checked before it ends, and the reviewer sees the plan. */
  planClosure: boolean;
  /** The prompt says which work needs a list; the card reminds once. */
  planTrigger: boolean;
};

export const DEFAULT_HARNESS_FLAGS: HarnessFlags = {
  outcomeCards: true,
  promptTiers: true,
  harnessNotes: true,
  compactHomePrompt: false,
  situationCard: true,
  effortEscalation: true,
  stopCheck: true,
  sectionedSummary: true,
  learningLoop: true,
  stateCard: true,
  carryWholeReads: false,
  windowGuard: false,
  childStatusAtLimit: false,
  siblingBriefs: false,
  resumeBudget: false,
  planTools: true,
  planCard: true,
  planClosure: true,
  planTrigger: true,
};

const FLAG_NAMES = Object.keys(DEFAULT_HARNESS_FLAGS) as Array<keyof HarnessFlags>;

function isFlagName(name: string): name is keyof HarnessFlags {
  return (FLAG_NAMES as string[]).includes(name);
}

/** Parse `name:on,name:off` (e.g. AGENT_FLAGS); unknown parts ignored. */
export function parseHarnessFlags(raw: string | undefined): HarnessFlags {
  const flags: HarnessFlags = { ...DEFAULT_HARNESS_FLAGS };
  for (const part of (raw ?? '').split(',')) {
    const [name = '', value] = part.split(':').map((piece) => piece.trim());
    if (!isFlagName(name)) continue;
    if (value === 'on') flags[name] = true;
    if (value === 'off') flags[name] = false;
  }
  return flags;
}
