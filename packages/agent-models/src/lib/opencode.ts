/** What the API says about the OpenCode account. */

export const GO_METERS = ['rolling', 'weekly', 'monthly'] as const;
export type GoMeterName = (typeof GO_METERS)[number];

/** `reached`: OpenCode says this limit is used up. */
export type GoMeter = { usedPercent: number; resetsAt: string; reached: boolean };
export type GoUsage = Record<GoMeterName, GoMeter>;

export type OpenCodeStatus = {
  source: 'environment' | 'saved' | null;
  url: string;
  /** The Go plan's meters, or 'none' without a plan. Null: not connected, or OpenCode did not say. */
  go: GoUsage | 'none' | null;
};
