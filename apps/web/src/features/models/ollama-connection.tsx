import { useEffect, useState, type FormEvent } from 'react';
import type { OllamaStatus } from '@agent/agent-models';

import { connectOllama, disconnectOllama, fetchOllamaStatus } from '@/api/agent-client';
import { Button } from '@/components/ui/button';

const KEYS_URL = 'https://ollama.com/settings/keys';

/** The connection to Ollama as the server reports it; null until it answered. */
export function useOllamaConnection() {
  const [status, setStatus] = useState<OllamaStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    fetchOllamaStatus().then(
      (next) => current && setStatus(next),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, []);
  return { status, failed, setStatus };
}

export type OllamaConnectionState = ReturnType<typeof useOllamaConnection>;

/** Asks for the key. The server checks it with Ollama before it saves it. */
export function OllamaKeyForm({ onConnected, autoFocus }: { onConnected: (status: OllamaStatus) => void; autoFocus?: boolean }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onConnected(await connectOllama(key));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-2" onSubmit={(event) => void submit(event)}>
      <div className="flex gap-2">
        <input
          type="password"
          autoComplete="off"
          autoFocus={autoFocus}
          aria-label="Ollama key"
          placeholder="Ollama key"
          className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm text-foreground"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
        <Button type="submit" className="h-9" disabled={busy || key.trim() === ''}>
          {busy ? 'Checking…' : 'Connect'}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <p className="type-caption text-muted-foreground">
        Create a key at{' '}
        <a className="underline" href={KEYS_URL} target="_blank" rel="noreferrer">
          ollama.com/settings/keys
        </a>
        . It stays on this computer and is sent only to Ollama.
      </p>
    </form>
  );
}

/** The account part of Settings → Models. */
export function OllamaConnectionSection({ connection }: { connection: OllamaConnectionState }) {
  const { status, setStatus } = connection;
  const [replacing, setReplacing] = useState(false);
  if (!status) return null;

  const form = (
    <OllamaKeyForm
      onConnected={(next) => {
        setStatus(next);
        setReplacing(false);
      }}
    />
  );
  return (
    <section className="flex flex-col gap-2">
      <p className="type-caption font-medium text-foreground">Ollama account</p>
      {status.source === 'environment' ? (
        <p className="text-xs text-muted-foreground">
          Connected with the key in <code className="font-mono">OLLAMA_API_KEY</code>, which is used instead of a saved
          one.
        </p>
      ) : status.source === 'saved' ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">Connected.</p>
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setReplacing(!replacing)}>
                Change key
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 text-xs"
                onClick={() => void disconnectOllama().then(setStatus, () => undefined)}
              >
                Disconnect
              </Button>
            </div>
          </div>
          {replacing ? form : null}
        </>
      ) : (
        <>
          {status.connected ? (
            <p className="text-xs text-muted-foreground">
              Using <code className="font-mono">{status.url}</code> without a key.
            </p>
          ) : null}
          {form}
        </>
      )}
    </section>
  );
}
