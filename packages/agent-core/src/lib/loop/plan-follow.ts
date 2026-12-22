/**
 * Follows the thread's plan through one run. The model wrote the plan long
 * before the end of its prompt; this decides what the harness card repeats of
 * it, and when, so that the goal and the open steps stay where the model
 * attends most.
 */
import {
  CARD_MARKS,
  isPlanScoped,
  isThreadPlanEmpty,
  planOpenTodos,
  TASK_CLASS_MARKS,
  type PlanTodo,
  type ThreadPlan,
} from '@agent/agent-models';

const DECISIONS_SHOWN = 6;
const LINE_MAX_CHARS = 200;

export type PlanCardPart = { ids: string[]; lines: string[]; advice: string[] };

type Progress = { step: number; edits: number; editedFiles: number };

type PlanFollowOptions = {
  /** Absent when the run has no plan tools. */
  read: (() => Promise<ThreadPlan>) | undefined;
  /** Repeat the plan on the card. */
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
  private firstVersion: string | null | undefined;
  private version: string | null = null;
  private stepsShownAt = 0;
  private editsAtUpdate = 0;
  private reminded = false;
  private part: PlanCardPart | null = null;

  constructor(private readonly options: PlanFollowOptions) {}

  /** Read the plan as it is before this step's model call, and settle what the card says about it. */
  async observe(now: Progress): Promise<void> {
    if (!this.options.read) return;
    const read = await this.options.read();
    this.plan = isThreadPlanEmpty(read) ? null : read;
    const version = this.plan?.updatedAt ?? null;
    if (this.firstVersion === undefined) this.firstVersion = version;
    if (version !== this.version || now.step === 1) {
      // The model has just seen the whole plan: in the opening prompt, or as the tool's result.
      this.version = version;
      this.stepsShownAt = now.step;
      this.editsAtUpdate = now.edits;
    }
    this.part = this.compose(now);
  }

  /** What the card of this step says about the plan; null when nothing. */
  get card(): PlanCardPart | null {
    return this.part;
  }

  /** The plan this run works on: written in it, or left with open steps by an earlier one. */
  get current(): ThreadPlan | null {
    const { plan } = this;
    if (!plan) return null;
    return this.written || planOpenTodos(plan).length > 0 ? plan : null;
  }

  /**
   * What must be finished or dropped before the run ends. A finalized plan is
   * always held to; `everyList` also holds a run to a list it wrote itself.
   */
  openAtEnd(everyList: boolean): { open: PlanTodo[]; scoped: boolean } {
    const { plan } = this;
    const held = plan?.final?.trim() || (everyList && this.written);
    return plan && held
      ? { open: planOpenTodos(plan), scoped: isPlanScoped(plan) }
      : { open: [], scoped: false };
  }

  private get written(): boolean {
    return this.version !== this.firstVersion;
  }

  private compose(now: Progress): PlanCardPart | null {
    const part: PlanCardPart = { ids: [], lines: [], advice: [] };
    if (this.options.show) this.repeatPlan(part, now);
    if (this.options.remind) this.remindOnce(part, now);
    return part.ids.length > 0 ? part : null;
  }

  private repeatPlan(part: PlanCardPart, now: Progress): void {
    const plan = this.current;
    const open = plan ? planOpenTodos(plan) : [];
    if (!plan || open.length === 0) return;

    part.ids.push('plan:now');
    if (plan.goal.trim()) part.lines.push(line('Goal', plan.goal));
    const doing = open.find((todo) => todo.status === 'in_progress');
    const next = doing ?? open[0];
    const position = plan.todos.indexOf(next) + 1;
    part.lines.push(
      line(
        doing ? 'Now' : 'Next',
        `step ${position} of ${plan.todos.length}, ${named(next)}`,
      ),
    );

    if (now.step - this.stepsShownAt >= CARD_MARKS.planStepsEvery) {
      this.stepsShownAt = now.step;
      part.ids.push('plan:steps');
      for (const todo of open)
        if (todo !== next) part.lines.push(line('Open step', named(todo)));
      for (const decision of plan.decisions.slice(-DECISIONS_SHOWN))
        part.lines.push(line('Decided', decision.text));
      if (!this.written)
        part.lines.push(
          'This plan is from an earlier request. Follow it only if the current request continues it.',
        );
    }

    const edits = now.edits - this.editsAtUpdate;
    if (this.written && edits >= CARD_MARKS.planStaleEdits) {
      part.ids.push('plan:stale');
      part.advice.push(
        `${edits} edits since the steps were last updated. If a step is finished, report it with todo (done, start) in the same turn as your next call.`,
      );
    }
  }

  private remindOnce(part: PlanCardPart, now: Progress): void {
    if (this.reminded || this.current) return;
    if (now.editedFiles < TASK_CLASS_MARKS.medium.editedFiles) return;
    this.reminded = true;
    part.ids.push('plan:none');
    part.advice.push(
      `You edited ${now.editedFiles} files without a list of steps. If parts of the request are still open, write them with todo now.`,
    );
  }
}
