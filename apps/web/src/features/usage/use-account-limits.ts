import { useEffect, useState } from 'react';
import { isOpenCode, type ProviderId } from '@agent/agent-models';

import { fetchOllamaBalance, fetchOpenCodeStatus } from '@/api/agent-client';
import { goLimits, ollamaLimits, type AccountLimit } from './account-limits';

/** Ollama asks clients to poll its balance once a minute. */
const POLL_MS = 60_000;

/**
 * The limits of the account behind a provider, kept fresh; empty when it has
 * none we can see: pay as you go, a model on this computer, not connected.
 */
export function useAccountLimits(provider: ProviderId): AccountLimit[] {
  const [answer, setAnswer] = useState<{ provider: ProviderId; limits: AccountLimit[] } | null>(null);

  useEffect(() => {
    if (provider === 'local' || provider === 'opencode') return;
    let cancelled = false;
    const poll = async () => {
      try {
        const limits = isOpenCode(provider) ? await goPlanLimits() : ollamaLimits(await fetchOllamaBalance());
        if (!cancelled) setAnswer({ provider, limits });
      } catch {
        // The last answer stays; the next poll may do better.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [provider]);

  return answer?.provider === provider ? answer.limits : [];
}

async function goPlanLimits(): Promise<AccountLimit[]> {
  const { go } = await fetchOpenCodeStatus();
  return go && go !== 'none' ? goLimits(go) : [];
}
