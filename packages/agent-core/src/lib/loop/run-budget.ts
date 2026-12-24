/** Prompt-token and wall-clock spend for one run, including sub-agents. */
import {
  addCost,
  addKnown,
  CHARS_PER_TOKEN,
  limitMessage,
  totalRunUsage,
  type RunUsage,
  type TokenUsage,
} from '@agent/agent-models';

import { BUDGET_WARN_RATIO, type AgentLimits } from './limits';

/**
 * What a run has spent (its own model calls plus its sub-agents') against
 * its prompt-token and wall-clock caps. `usage` is the run's live tally:
 * charges land in it, and the loop reports it when the run ends.
 */
export class RunBudget {
  private warned = false;
  private waitedMs = 0;
  private waits = 0;
  private waitStartedAt = 0;

  constructor(
    private readonly usage: RunUsage,
    private readonly limits: AgentLimits,
    private readonly startedAt: number,
  ) {}

  async waitingOnUser<T>(pending: Promise<T>): Promise<T> {
    if (this.waits++ === 0) this.waitStartedAt = Date.now();
    try {
      return await pending;
    } finally {
      if (--this.waits === 0) this.waitedMs += Date.now() - this.waitStartedAt;
    }
  }

  private workedMs(): number {
    const ongoing = this.waits > 0 ? Date.now() - this.waitStartedAt : 0;
    return Date.now() - this.startedAt - this.waitedMs - ongoing;
  }

  get maxPromptTokens(): number | undefined {
    return this.limits.maxPromptTokens;
  }

  spent(): number {
    return totalRunUsage(this.usage).promptTokens;
  }

  childCalls(): number {
    return this.usage.children.calls;
  }

  snapshot(): RunUsage {
    return {
      own: { ...this.usage.own },
      children: { ...this.usage.children },
    };
  }

  chargeOwn(
    turnUsage: TokenUsage | undefined,
    estimatedPrompt: number,
    content: string | null | undefined,
  ): boolean {
    const own = this.usage.own;
    own.calls += 1;
    if (turnUsage) {
      own.promptTokens += turnUsage.promptTokens;
      own.completionTokens += turnUsage.completionTokens;
      if (turnUsage.cachedTokens !== undefined)
        own.cachedTokens = addKnown(own.cachedTokens, turnUsage.cachedTokens);
      if (turnUsage.cost) own.cost = addCost(own.cost, turnUsage.cost);
      return false;
    }
    own.estimatedCalls += 1;
    own.promptTokens += estimatedPrompt;
    own.completionTokens += Math.ceil((content ?? '').length / CHARS_PER_TOKEN);
    return true;
  }

  chargeChild(child: RunUsage): void {
    const total = totalRunUsage(child);
    const children = this.usage.children;
    children.promptTokens += total.promptTokens;
    children.completionTokens += total.completionTokens;
    children.calls += total.calls;
    children.estimatedCalls += total.estimatedCalls;
    if (total.cachedTokens !== undefined)
      children.cachedTokens = addKnown(children.cachedTokens, total.cachedTokens);
    if (total.cost) children.cost = addCost(children.cost, total.cost);
  }

  remaining(): number | undefined {
    if (this.limits.maxPromptTokens === undefined) return undefined;
    return Math.max(0, this.limits.maxPromptTokens - this.spent());
  }

  exceeded(nextCall = 0): string | null {
    const { maxPromptTokens, maxWallMs } = this.limits;
    const spent = this.spent();
    if (maxPromptTokens !== undefined && spent >= maxPromptTokens) {
      return limitMessage(
        'limit.tokens',
        `prompt token budget spent (${spent} of ${maxPromptTokens})`,
      );
    }
    if (
      maxPromptTokens !== undefined &&
      nextCall > 0 &&
      spent + nextCall > maxPromptTokens
    ) {
      return limitMessage(
        'limit.tokens',
        `prompt token budget nearly spent: the next call (~${nextCall}) would pass the cap (${spent} of ${maxPromptTokens})`,
      );
    }
    if (maxWallMs !== undefined && this.workedMs() >= maxWallMs) {
      return limitMessage(
        'limit.wall',
        `wall clock budget spent (${Math.round(maxWallMs / 1000)}s)`,
      );
    }
    return null;
  }

  nearLimit(): { spent: number; limit: number } | undefined {
    const limit = this.limits.maxPromptTokens;
    if (limit === undefined) return undefined;
    const spent = this.spent();
    return spent >= limit * BUDGET_WARN_RATIO ? { spent, limit } : undefined;
  }

  takeWarning(): { spent: number; limit: number } | undefined {
    const limit = this.limits.maxPromptTokens;
    if (this.warned || limit === undefined) return undefined;
    const spent = this.spent();
    if (spent < limit * BUDGET_WARN_RATIO) return undefined;
    this.warned = true;
    return { spent, limit };
  }
}
