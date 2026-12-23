/**
 * Follows the steps one run works on (`planOfRun`). The model wrote them long
 * before the end of its prompt; this decides what the harness card repeats
 * of them, and when, so that they stay where the model attends most.
 *
 * The card speaks only while the run is at a step. It never says what comes
 * next: after "do phase 1" that would push the run into phase 2.
 */
import {
  CARD_MARKS,
  isOpenTodo,
  isWorkedOn,
  planOfRun,
  planStepsToSettle,
  TASK_CLASS_MARKS,
  type PlanTodo,
  type ThreadPlan,
} from '@agent/agent-models';

const DECISIONS_SHOWN = 6;
const LINE_MAX_CHARS = 200;

export type PlanCardPart = { ids: string[]; lines: string[]; advice: string[] };

type Progress = { step: number; edits: number; editedFiles: number };

type PlanFollowOptions = {
  runId: string;
  /** Absent when the run has no plan tools. */
  read: (() => Promise<ThreadPlan>) | undefined;
  /** Repeat the steps on the card. */
  show: boolean;
  /** Remind once when the work outgrew a run without a list. */
  remind: boolean;
};

function line(label: string, text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return `${label}: ${flat.length > LINE_MAX_CHARS ? `${flat.slice(0, LINE_MAX_CHARS)}…` : flat}`;
}

const named = (todo: PlanTodo) => `${todo.content} (${todo.id})`;

export class PlanFollow {
  private plan: ThreadPlan | null = null;
  private stepsShownAt = 0;
  private editsAtUpdate = 0;
  private reminded = false;
  private part: PlanCardPart | null = null;

  constructor(private readonly options: PlanFollowOptions) {}

  /** Read the plan as it is before this step's model call, and settle what the card says about it. */
  async observe(now: Progress): Promise<void> {
    if (!this.options.read) return;
    const plan = await this.options.read();
    // By content: two writes can carry the same millisecond.
    if (JSON.stringify(plan) !== JSON.stringify(this.plan)) {
      // The model has just seen the whole plan, as the tool's result.
      this.stepsShownAt = now.step;
      this.editsAtUpdate = now.edits;
    }
    this.plan = plan;
    this.part = this.compose(now);
  }

  /** What the card of this step says about the plan; null when nothing. */
  get card(): PlanCardPart | null {
    return this.part;
  }

  /** The part of the plan this run took on; null when none. */
  get taken(): ThreadPlan | null {
    return this.plan && planOfRun(this.plan, this.options.runId);
  }

  /** The same, read now: a step can be reported in the very turn that asks for a review. */
  async takenNow(): Promise<ThreadPlan | null> {
    const plan = await this.options.read?.();
    return plan ? planOfRun(plan, this.options.runId) : null;
  }

  /** The open steps to ask about before the run ends. */
  get stepsToSettle(): PlanTodo[] {
    return this.plan ? planStepsToSettle(this.plan, this.options.runId) : [];
  }

  private compose(now: Progress): PlanCardPart | null {
    const part: PlanCardPart = { ids: [], lines: [], advice: [] };
    if (this.options.show) this.repeatSteps(part, now);
    if (this.options.remind) this.remindOnce(part, now);
    return part.ids.length > 0 ? part : null;
  }

  private repeatSteps(part: PlanCardPart, now: Progress): void {
    const { plan, taken } = this;
    const { runId } = this.options;
    const current = taken?.todos.find((todo) => isWorkedOn(todo, runId));
    if (!plan || !taken || !current) return;

    part.ids.push('plan:now');
    if (taken.goal.trim()) part.lines.push(line('Goal', taken.goal));
    const position = plan.todos.indexOf(current) + 1;
    part.lines.push(
      line('Now', `step ${position} of ${plan.todos.length}, ${named(current)}`),
    );

    if (now.step - this.stepsShownAt >= CARD_MARKS.planStepsEvery) {
      this.stepsShownAt = now.step;
      part.ids.push('plan:steps');
      const label =
        plan.scope?.runId === runId
          ? 'Open step'
          : 'Also open, if the request covers it';
      for (const todo of taken.todos)
        if (todo !== current && isOpenTodo(todo))
          part.lines.push(line(label, named(todo)));
      for (const decision of plan.decisions.slice(-DECISIONS_SHOWN))
        part.lines.push(line('Decided', decision.text));
    }

    const edits = now.edits - this.editsAtUpdate;
    if (edits >= CARD_MARKS.planStaleEdits) {
      part.ids.push('plan:stale');
      part.advice.push(
        `${edits} edits since the steps were last updated. If a step is finished, report it with todo (done, start) in the same turn as your next call.`,
      );
    }
  }

  private remindOnce(part: PlanCardPart, now: Progress): void {
    if (this.reminded || this.taken) return;
    if (now.editedFiles < TASK_CLASS_MARKS.medium.editedFiles) return;
    this.reminded = true;
    part.ids.push('plan:none');
    part.advice.push(
      `You edited ${now.editedFiles} files without a list of steps. If parts of the request are still open, write them with todo now.`,
    );
  }
}
