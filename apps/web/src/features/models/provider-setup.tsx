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
import { Spinner } from '@/components/ui/spinner';
import { clearSettingsReason } from '@/features/settings/open-settings';
import { cn } from '@/lib/utils';
import { refreshModels, refreshProviders, setProviderStatus, useModelList, useProviderStatus, type ModelList } from './providers';

export function ProviderSetup() {
  const { ollama, openCode } = useProviderStatus();
  useEffect(refreshProviders, []);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Account name="Ollama Cloud" state={ollama && (ollama.cloud.connected ? ready('Connected') : idle('Not connected'))}>
        {ollama ? (
          <KeyForm
            account="Ollama"
            variable="OLLAMA_API_KEY"
            source={ollama.cloud.source}
            connect={async (key) => setProviderStatus({ ollama: await connectOllama(key) })}
            disconnect={async () => setProviderStatus({ ollama: await disconnectOllama() })}
          >
            Create a key at <Out href="https://ollama.com/settings/keys">ollama.com/settings/keys</Out>. It stays on this computer and is
            sent only to Ollama.
          </KeyForm>
        ) : null}
      </Account>
      <Account name="OpenCode" state={openCode && openCodeState(openCode)}>
        {openCode ? (
          <KeyForm
            account="OpenCode"
            variable="OPENCODE_API_KEY"
            source={openCode.source}
            connect={async (key) => setProviderStatus({ openCode: await connectOpenCode(key) })}
            disconnect={async () => setProviderStatus({ openCode: await disconnectOpenCode() })}
          >
            One key for both: pay as you go, and Go in workspace chats. Create it at{' '}
            <Out href="https://opencode.ai/console">opencode.ai/console</Out>, under API keys. It stays on this computer and is sent only to
            OpenCode.
          </KeyForm>
        ) : null}
        <p className="type-caption text-muted-foreground">
          What a chat sends goes to OpenCode and to the company that runs the model.{' '}
          <Out href="https://opencode.ai/docs/console/models/#privacy">Who keeps what</Out>
        </p>
      </Account>
      <LocalAccount status={ollama?.local ?? null} />
    </div>
  );
}

type AccountState = { text: string; tone: 'ready' | 'idle' | 'problem' };
const ready = (text: string): AccountState => ({ text, tone: 'ready' });
const idle = (text: string): AccountState => ({ text, tone: 'idle' });
const problem = (text: string): AccountState => ({ text, tone: 'problem' });

function openCodeState({ source, go }: OpenCodeStatus): AccountState {
  if (source === null) return idle('Not connected');
  if (go === 'none') return ready('Connected, no Go plan');
  return ready(go ? 'Connected, with a Go plan' : 'Connected');
}

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="underline underline-offset-2" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

/** `state` is null while it is being found out. */
function Account({ name, state, children }: { name: string; state: AccountState | null; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
        <h4 className="type-ui shrink-0 font-medium text-foreground">{name}</h4>
        <span
          role="status"
          className={cn(
            'type-caption flex min-w-0 items-center gap-1.5',
            state?.tone === 'ready' ? 'text-[var(--status-ok)]' : state?.tone === 'problem' ? 'text-destructive' : 'text-muted-foreground',
          )}
        >
          {state ? (
            state.text
          ) : (
            <>
              <Spinner /> Checking…
            </>
          )}
        </span>
      </div>
      {children}
    </section>
  );
}

/** Runs one request at a time and says so. What it throws is kept, to be shown where the user looks. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, clearError: () => setError(null) };
}

/** Results stay on the card, not in a toast: a toast over the window takes its first Escape. */
function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-xs text-destructive">
      {children}
    </p>
  );
}

function Done({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="type-caption text-foreground">
      {children}
    </p>
  );
}

function CheckedField({
  label,
  type,
  initial = '',
  action,
  busyAction,
  save,
}: {
  label: string;
  type: 'password' | 'text';
  initial?: string;
  /** The button's words, before and while the server checks the value. */
  action: string;
  busyAction: string;
  save: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  const { busy, error, run, clearError } = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => save(value));
  };
  return (
    <form className="flex flex-col gap-1.5" onSubmit={submit} aria-busy={busy}>
      <div className="flex flex-wrap gap-2">
        <input
          type={type}
          autoComplete="off"
          spellCheck={false}
          aria-label={label}
          aria-invalid={error !== null}
          placeholder={label}
          readOnly={busy}
          className="h-8 min-w-40 flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none read-only:opacity-60 focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            clearError();
          }}
        />
        <Button type="submit" size="sm" className="h-8 min-w-24" disabled={busy || value.trim() === ''}>
          {busy ? (
            <>
              <Spinner /> {busyAction}
            </>
          ) : (
            action
          )}
        </Button>
      </div>
      {error ? <Problem>{error}</Problem> : null}
    </form>
  );
}

function KeyForm({
  account,
  variable,
  source,
  connect,
  disconnect,
  children,
}: {
  account: string;
  /** The environment variable that wins over a saved key. */
  variable: string;
  source: 'environment' | 'saved' | null;
  connect: (key: string) => Promise<void>;
  disconnect: () => Promise<void>;
  /** Where to get a key, and where it goes. */
  children: ReactNode;
}) {
  const [replacing, setReplacing] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const { busy: disconnecting, error, run } = useAction();
  if (source === 'environment')
    return (
      <p className="type-caption text-muted-foreground">
        The key in <code className="font-mono">{variable}</code> is used. Change it where you set it.
      </p>
    );

  const leave = async () => {
    await disconnect();
    setReplacing(false);
    setDone('Disconnected. The key was removed from this computer.');
  };
  return (
    <>
      {source === 'saved' ? (
        <div className="flex gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            aria-expanded={replacing}
            disabled={disconnecting}
            onClick={() => setReplacing(!replacing)}
          >
            {replacing ? 'Keep this key' : 'Change key'}
          </Button>
          <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" disabled={disconnecting} onClick={() => void run(leave)}>
            {disconnecting ? (
              <>
                <Spinner /> Disconnecting…
              </>
            ) : (
              'Disconnect'
            )}
          </Button>
        </div>
      ) : null}
      {error ? <Problem>{error}</Problem> : null}
      {done && !replacing ? <Done>{done}</Done> : null}
      {source === null || replacing ? (
        <>
          <CheckedField
            // Another account state: what was typed before does not belong to it.
            key={source}
            label={`${account} API key`}
            type="password"
            action="Connect"
            busyAction="Connecting…"
            save={async (key) => {
              await connect(key);
              setReplacing(false);
              clearSettingsReason();
              setDone('The key works. Choose a provider with + in the message box.');
            }}
          />
          <p className="type-caption text-muted-foreground">{children}</p>
        </>
      ) : null}
    </>
  );
}

function localState(list: ModelList): AccountState | null {
  if (list.loading && !list.loaded) return null;
  if (list.error) return problem('Not running');
  if (!list.loaded) return null;
  const count = list.models.length;
  return count > 0 ? ready(`Running, ${count} ${count === 1 ? 'model' : 'models'}`) : idle('Running, no models yet');
}

/** Ollama on this computer has no account: it runs at its address, or it does not. */
function LocalAccount({ status }: { status: OllamaStatus['local'] | null }) {
  const list = useModelList('local');
  const [done, setDone] = useState<string | null>(null);
  const check = async (url: string) => {
    setDone(null);
    setProviderStatus({ ollama: await setLocalOllama(url) });
    const { error, models } = await refreshModels('local');
    if (error) throw new Error(error);
    clearSettingsReason();
    setDone(`Ollama answered, with ${models.length} ${models.length === 1 ? 'model' : 'models'}.`);
  };
  return (
    <Account name="Ollama Local" state={status && localState(list)}>
      {status?.source === 'environment' ? (
        <p className="type-caption text-muted-foreground">
          The address in <code className="font-mono">OLLAMA_LOCAL_BASE_URL</code> is used: {status.url}
        </p>
      ) : null}
      {status && status.source !== 'environment' ? (
        <CheckedField key={status.url} label="Ollama address" type="text" initial={status.url} action="Check" busyAction="Checking…" save={check} />
      ) : null}
      {done && !list.error ? <Done>{done}</Done> : null}
      {list.loaded && list.models.length === 0 ? (
        <p className="type-caption text-muted-foreground">
          Get a model with <code className="font-mono">ollama pull &lt;model&gt;</code>
        </p>
      ) : null}
    </Account>
  );
}
