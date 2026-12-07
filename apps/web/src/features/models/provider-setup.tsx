import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import type { OllamaEndpoint, OllamaStatus } from '@agent/agent-models';

import { connectOllama, disconnectOllama, setLocalOllama } from '@/api/agent-client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toastError } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { PROVIDER_NAMES, refreshModels, refreshProviders, setProviderStatus, useModelList, useProviderStatus } from './providers';

const KEYS_URL = 'https://ollama.com/settings/keys';

/** Choose and set up the provider, from the composer. */
export function ProviderDialog({
  open,
  onOpenChange,
  provider,
  onProviderChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  provider: OllamaEndpoint;
  onProviderChange: (provider: OllamaEndpoint) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Provider</DialogTitle>
          <DialogDescription>Where the models of your chats run.</DialogDescription>
        </DialogHeader>
        <ProviderSetup provider={provider} onProviderChange={onProviderChange} />
      </DialogContent>
    </Dialog>
  );
}

/** Both providers' setup. With `onProviderChange` one is chosen, and only that one's form shows. */
export function ProviderSetup({
  provider,
  onProviderChange,
}: {
  provider?: OllamaEndpoint;
  onProviderChange?: (provider: OllamaEndpoint) => void;
}) {
  const status = useProviderStatus();
  const group = useId();
  useEffect(refreshProviders, []);
  if (!status) return <p className="text-xs text-muted-foreground">Loading…</p>;

  const section = (id: OllamaEndpoint, state: string, form: ReactNode) => (
    <ProviderSection
      id={id}
      state={state}
      group={group}
      {...(onProviderChange ? { selected: provider === id, onSelect: () => onProviderChange(id) } : {})}
    >
      {!onProviderChange || provider === id ? form : null}
    </ProviderSection>
  );
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      {...(onProviderChange ? { role: 'radiogroup', 'aria-label': 'Provider' } : {})}
    >
      {section('cloud', status.cloud.connected ? 'Connected' : 'Needs an API key', <CloudForm status={status.cloud} />)}
      {section('local', status.local.url, <LocalForm key={status.local.url} status={status.local} />)}
    </div>
  );
}

function ProviderSection({
  id,
  state,
  group,
  selected,
  onSelect,
  children,
}: {
  id: OllamaEndpoint;
  state: string;
  /** The radio buttons' shared name. */
  group: string;
  selected?: boolean;
  onSelect?: () => void;
  children: ReactNode;
}) {
  const title = (
    <>
      <span className="shrink-0 text-sm font-medium text-foreground">{PROVIDER_NAMES[id]}</span>
      <span className="type-caption ml-auto min-w-0 truncate text-muted-foreground">{state}</span>
    </>
  );
  return (
    <section className={cn('flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3', selected && 'border-ring bg-accent/30')}>
      {onSelect ? (
        <label className="flex cursor-pointer items-center gap-2">
          <input type="radio" name={group} value={id} checked={selected === true} onChange={onSelect} />
          {title}
        </label>
      ) : (
        <div className="flex items-center gap-2">{title}</div>
      )}
      {children}
    </section>
  );
}

/** One text field the server checks before it saves. */
function CheckedField({
  label,
  type,
  initial = '',
  save,
  onSaved,
}: {
  label: string;
  type: 'password' | 'text';
  initial?: string;
  save: (value: string) => Promise<OllamaStatus>;
  onSaved?: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setProviderStatus(await save(value));
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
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

function CloudForm({ status }: { status: OllamaStatus['cloud'] }) {
  const [replacing, setReplacing] = useState(false);
  const endpoint = (
    <p className="type-caption text-muted-foreground">
      Endpoint <code className="font-mono">{status.url}</code>
    </p>
  );
  if (status.source === 'environment') {
    return (
      <>
        {endpoint}
        <p className="text-xs text-muted-foreground">
          The key in <code className="font-mono">OLLAMA_API_KEY</code> is used.
        </p>
      </>
    );
  }
  const form = (
    <>
      <CheckedField label="Ollama API key" type="password" save={connectOllama} onSaved={() => setReplacing(false)} />
      <p className="type-caption text-muted-foreground">
        Create a key at{' '}
        <a className="underline" href={KEYS_URL} target="_blank" rel="noreferrer">
          ollama.com/settings/keys
        </a>
        . It stays on this computer and is sent only to Ollama.
      </p>
    </>
  );
  return (
    <>
      {endpoint}
      {status.source === 'saved' ? (
        <div className="flex gap-1">
          <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setReplacing(!replacing)}>
            Change key
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() =>
              void disconnectOllama().then(setProviderStatus, (error: unknown) =>
                toastError(error instanceof Error ? error.message : String(error), 'Could not disconnect'),
              )
            }
          >
            Disconnect
          </Button>
        </div>
      ) : null}
      {status.source === null || replacing ? form : null}
    </>
  );
}

function LocalForm({ status }: { status: OllamaStatus['local'] }) {
  const list = useModelList('local');
  return (
    <>
      {status.source === 'environment' ? (
        <p className="text-xs text-muted-foreground">
          The address in <code className="font-mono">OLLAMA_LOCAL_BASE_URL</code> is used.
        </p>
      ) : (
        <CheckedField
          label="Ollama address"
          type="text"
          initial={status.url}
          save={setLocalOllama}
          onSaved={() => void refreshModels('local')}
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
