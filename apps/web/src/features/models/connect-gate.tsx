import { useState, type ReactNode } from 'react';
import { PRODUCT } from '@agent/agent-models';

import { Button } from '@/components/ui/button';
import { OllamaKeyForm, useOllamaConnection } from './ollama-connection';

/** The app, or on a first start "Connect Ollama". Skippable: a local Ollama needs no key. */
export function ConnectGate({ children }: { children: ReactNode }) {
  const { status, failed, setStatus } = useOllamaConnection();
  const [skipped, setSkipped] = useState(false);
  if (status?.connected || skipped || failed) return children;
  if (!status) return null;
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-8">
      <h1 className="type-hero-title text-foreground/95">Connect Ollama</h1>
      <p className="text-sm text-muted-foreground">
        {PRODUCT.title} runs on your Ollama account. Paste a key to start; you can change it later in Settings → Models.
      </p>
      <OllamaKeyForm autoFocus onConnected={setStatus} />
      <Button type="button" variant="ghost" size="sm" className="self-start text-xs text-muted-foreground" onClick={() => setSkipped(true)}>
        Not now: I use Ollama on this computer
      </Button>
    </main>
  );
}
