/** What only Ollama has: its connection, its model names, its account balance. */

export type OllamaStatus = {
  cloud: {
    connected: boolean;
    source: 'environment' | 'saved' | null;
    url: string;
  };
  local: {
    url: string;
    source: 'environment' | 'saved' | 'default';
  };
};

export function cloudModelId(id: string): string {
  return id.replace(/[:-]cloud$/, '');
}

export type OllamaBalanceLimit = {
  remainingPercent: number;
  resetsAt: string;
};

export type OllamaBalanceLegacy = {
  session: OllamaBalanceLimit;
  weekly: OllamaBalanceLimit;
};

export type OllamaBalanceModern = {
  balanceUsd: number;
  allowanceUsd: number;
  period: { from: string; until: string };
};

export type OllamaBalance = {
  legacy?: OllamaBalanceLegacy;
  modern?: OllamaBalanceModern;
  purchasedUsd?: number;
};
