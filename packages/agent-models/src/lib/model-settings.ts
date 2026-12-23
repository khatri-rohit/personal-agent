/**
 * The model and thinking of side calls (Settings → Models). Sub-agents have
 * no setting: they use the chat's model.
 */

export type SideCallThinking = 'off' | 'low' | 'medium' | 'high';

export const SIDE_CALL_THINKING_LEVELS: readonly SideCallThinking[] = [
  'off',
  'low',
  'medium',
  'high',
] as const;

export type SideCallSettings = {
  /** Empty: the chat's model. In a run it is resolved, never empty. */
  summaryModel: string;
  thinking: {
    summary: SideCallThinking;
    learningReview: SideCallThinking;
  };
};

export type ModelSettings = SideCallSettings & { webFallbacks: boolean };

export function emptyModelSettings(): ModelSettings {
  return {
    summaryModel: '',
    thinking: { summary: 'medium', learningReview: 'high' },
    webFallbacks: false,
  };
}

export function isSideCallThinking(value: unknown): value is SideCallThinking {
  return (
    typeof value === 'string' && (SIDE_CALL_THINKING_LEVELS as readonly string[]).includes(value)
  );
}
