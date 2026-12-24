/** Connecting each account: its key or address, checked by the server before it is saved. */
import { errorText, type OllamaStatus, type OpenCodeStatus } from '@agent/agent-models';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';

import {
  connectOllama,
  connectOpenCode,
  disconnectOllama,
  disconnectOpenCode,
  setLocalOllama,
} from '@/api/agent-client';
import { Button } from '@/components/ui/button';
import { toastError } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { refreshModels, refreshProviders, setProviderStatus, useModelList, useProviderStatus } from './providers';

export function ProviderSetup() {
  const status = useProviderStatus();
  useEffect(refreshProviders, []);
  if (!status) return <p className="type-caption text-muted-foreground">Loading…</p>;
  const { ollama, openCode } = status;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Account
        name="Ollama Cloud"
        state={ollama.cloud.connected ? 'Connected' : 'Not connected'}
        ready={ollama.cloud.connected}
      >
        <KeyForm
          label="Ollama API key"
          variable="OLLAMA_API_KEY"
          source={ollama.cloud.source}
          connect={async (key) => setProviderStatus({ ollama: await connectOllama(key) })}
          disconnect={async () => setProviderStatus({ ollama: await disconnectOllama() })}
        >
          Create a key at <Out href="https://ollama.com/settings/keys">ollama.com/settings/keys</Out>. It stays on this computer and is sent
          only to Ollama.
        </KeyForm>
      </Account>
      <Account name="OpenCode" state={openCodeState(openCode)} ready={openCode.source !== null}>
        <KeyForm
          label="OpenCode API key"
          variable="OPENCODE_API_KEY"
          source={openCode.source}
          connect={async (key) => setProviderStatus({ openCode: await connectOpenCode(key) })}
          disconnect={async () => setProviderStatus({ openCode: await disconnectOpenCode() })}
        >
          One key for both: pay as you go, and Go in workspace chats. Create it at{' '}
          <Out href="https://opencode.ai/console">opencode.ai/console</Out>, under API keys. It stays on this computer and is sent only to
          OpenCode.
        </KeyForm>
        <p className="type-caption text-muted-foreground">
          What a chat sends goes to OpenCode and to the company that runs the model.{' '}
          <Out href="https://opencode.ai/docs/console/models/#privacy">Who keeps what</Out>
        </p>
      </Account>
      <Account name="Ollama Local" state={ollama.local.url}>
        <LocalForm key={ollama.local.url} status={ollama.local} />
      </Account>
    </div>
  );
}

function openCodeState({ source, go }: OpenCodeStatus): string {
  if (source === null) return 'Not connected';
  if (go === 'none') return 'Connected, no Go plan';
  return go ? 'Connected, with a Go plan' : 'Connected';
}

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="underline underline-offset-2" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function Account({ name, state, ready = false, children }: { name: string; state: string; ready?: boolean; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex items-center gap-2">
        <h4 className="type-ui shrink-0 font-medium text-foreground">{name}</h4>
        <span className={cn('type-caption ml-auto min-w-0 truncate', ready ? 'text-[var(--status-ok)]' : 'text-muted-foreground')}>{state}</span>
      </div>
      {children}
    </section>
  );
}

/** `save` resolves once the server took the value; what it throws is shown. */
function CheckedField({ label, type, initial = '', save }: { label: string; type: 'password' | 'text'; initial?: string; save: (value: string) => Promise<void> }) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save(value);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-1.5" onSubmit={(event) => void submit(event)}>
      <div className="flex gap-2">
        <input
          type={type}
          autoComplete="off"
          spellCheck={false}
          aria-label={label}
          placeholder={label}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <Button type="submit" size="sm" className="h-8" disabled={busy || value.trim() === ''}>
          {busy ? 'Checking…' : 'Connect'}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function KeyForm({
  label,
  variable,
  source,
  connect,
  disconnect,
  children,
}: {
  label: string;
  /** The environment variable that wins over a saved key. */
  variable: string;
  source: 'environment' | 'saved' | null;
  connect: (key: string) => Promise<void>;
  disconnect: () => Promise<void>;
  /** Where to get a key, and where it goes. */
  children: ReactNode;
}) {
  const [replacing, setReplacing] = useState(false);
  if (source === 'environment')
    return (
      <p className="type-caption text-muted-foreground">
        The key in <code className="font-mono">{variable}</code> is used.
      </p>
    );
  return (
    <>
      {source === 'saved' ? (
        <div className="flex gap-1">
          <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => setReplacing(!replacing)}>
            Change key
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() => void disconnect().catch((error: unknown) => toastError(errorText(error), 'Could not disconnect'))}
          >
            Disconnect
          </Button>
        </div>
      ) : null}
      {source === null || replacing ? (
        <>
          <CheckedField
            label={label}
            type="password"
            save={async (key) => {
              await connect(key);
              setReplacing(false);
            }}
          />
          <p className="type-caption text-muted-foreground">{children}</p>
        </>
      ) : null}
    </>
  );
}

function LocalForm({ status }: { status: OllamaStatus['local'] }) {
  const list = useModelList('local');
  return (
    <>
      {status.source === 'environment' ? (
        <p className="type-caption text-muted-foreground">
          The address in <code className="font-mono">OLLAMA_LOCAL_BASE_URL</code> is used.
        </p>
      ) : (
        <CheckedField
          label="Ollama address"
          type="text"
          initial={status.url}
          save={async (url) => {
            setProviderStatus({ ollama: await setLocalOllama(url) });
            void refreshModels('local');
          }}
        />
      )}
      <p className="type-caption text-muted-foreground">
        {list.loading && !list.loaded
          ? 'Looking for models…'
          : (list.error ??
            (list.models.length > 0
              ? `${list.models.length} ${list.models.length === 1 ? 'model' : 'models'} found.`
              : 'Ollama is running, with no models. Get one with: ollama pull <model>'))}
      </p>
    </>
  );
}
