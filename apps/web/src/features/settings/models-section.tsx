/** The accounts models run on, and the few choices that hold for every chat. */
import { useEffect, useState } from 'react';
import {
  cloudModelId,
  errorText,
  SIDE_CALL_THINKING_LEVELS,
  type ModelSettings,
  type SideCallThinking,
} from '@agent/agent-models';

import { getModelSettings, putModelSettings } from '@/api/agent-client';
import { ProviderSetup } from '@/features/models/provider-setup';
import { useModelList } from '@/features/models/providers';
import { toastError } from '@/hooks/use-toast';
import { SelectRow, SettingGroup, SwitchRow } from './setting-parts';

const LEVELS = SIDE_CALL_THINKING_LEVELS.map((value) => ({
  value,
  label: value.charAt(0).toUpperCase() + value.slice(1),
}));

export function ModelsSection() {
  return (
    <div className="flex flex-col gap-6">
      <ProviderSetup />
      <SharedModelSettings />
    </div>
  );
}

function SharedModelSettings() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<'saving' | 'saved' | null>(null);
  useEffect(() => {
    getModelSettings().then(
      (view) => setSettings(view.settings),
      (err: unknown) => setError(errorText(err)),
    );
  }, []);

  if (!settings) return error ? <p className="text-xs text-destructive">{error}</p> : null;

  /** Shown at once; put back when the server does not take it. */
  const change = (part: Partial<ModelSettings>) => {
    const next = { ...settings, ...part };
    setSettings(next);
    setSaving('saving');
    putModelSettings(next).then(
      () => setSaving('saved'),
      (err: unknown) => {
        setSettings(settings);
        setSaving(null);
        toastError(errorText(err), 'The setting was not saved');
      },
    );
  };
  const thinking = (use: keyof ModelSettings['thinking']) => ({
    value: settings.thinking[use],
    options: LEVELS,
    onChange: (level: SideCallThinking) => change({ thinking: { ...settings.thinking, [use]: level } }),
  });

  return (
    <>
      <SettingGroup
        title="Background work"
        description="Small calls the agent makes beside a chat."
        aside={
          <span role="status" className="type-caption text-muted-foreground">
            {saving === 'saving' ? 'Saving…' : saving === 'saved' ? 'Saved' : ''}
          </span>
        }
      >
        <SummaryModelRow pick={settings.summaryModel} onPick={(summaryModel) => change({ summaryModel })} />
        <SelectRow label="Thinking for summaries" hint="When a long chat is shortened" {...thinking('summary')} />
        <SelectRow label="Thinking for memory suggestions" {...thinking('learningReview')} />
      </SettingGroup>
      <SettingGroup title="Web">
        <SwitchRow
          label="More web sources"
          hint="When Ollama's web search finds nothing or is not connected, ask Firecrawl and Tavily. They then see the search or the page address."
          checked={settings.webFallbacks}
          onChange={(webFallbacks) => change({ webFallbacks })}
        />
      </SettingGroup>
    </>
  );
}

function SummaryModelRow({ pick: saved, onPick }: { pick: string; onPick: (model: string) => void }) {
  const cloud = useModelList('cloud');
  // It may be saved under its other name (`glm-5.2:cloud`).
  const pick = cloud.models.find((model) => cloudModelId(model.id) === cloudModelId(saved))?.id ?? saved;
  const offered = pick === '' || cloud.models.some((model) => model.id === pick);
  return (
    <SelectRow
      label="Summary model"
      hint={
        !offered && cloud.loaded
          ? `Ollama no longer offers ${pick}: the chat's model is used.`
          : 'For chats on Ollama Cloud. Other chats use their own model.'
      }
      value={pick}
      options={[
        { value: '', label: 'Same as the chat' },
        ...(offered ? [] : [{ value: pick, label: pick }]),
        ...cloud.models.map(({ id }) => ({ value: id, label: id })),
      ]}
      onChange={onPick}
    />
  );
}
