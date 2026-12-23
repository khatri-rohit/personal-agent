'use client';

/** Providers, and the model and thinking of side calls. */

import {
  SIDE_CALL_THINKING_LEVELS,
  cloudModelId,
  type ModelSettings,
  type SideCallThinking,
} from '@agent/agent-models';
import { ProviderSetup } from '@/features/models/provider-setup';
import { useModelList, type ModelList } from '@/features/models/providers';
import { Button } from '@/components/ui/button';
import { ProfileSkeleton } from './profile-skeleton';

const SUMMARY_HINT =
  'For compaction and memory suggestions, in chats on Ollama Cloud.';

const SELECT_CLASS =
  'h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground';

export function ModelsTab({
  settings,
  saving,
  error,
  onChange,
  onSave,
}: {
  settings: ModelSettings | null;
  saving: boolean;
  error: string | null;
  onChange: (settings: ModelSettings) => void;
  onSave: () => Promise<void>;
}) {
  const cloud = useModelList('cloud');

  return (
    <div className="flex flex-col gap-3">
      <ProviderSetup />
      {error ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-3 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {settings ? (
        <>
          <div className="flex flex-col gap-1 border-t border-border pt-3">
            <label
              htmlFor="summary-model"
              className="type-caption font-medium text-foreground"
            >
              Summary model
            </label>
            <SummaryModelSelect
              pick={settings.summaryModel}
              cloud={cloud}
              onPick={(summaryModel) => onChange({ ...settings, summaryModel })}
            />
          </div>
          <div className="flex flex-col gap-2 border-t border-border pt-3">
            <p className="type-caption font-medium text-foreground">
              Side-call thinking
            </p>
            {(
              [
                ['summary', 'Summaries (compaction)'],
                ['learningReview', 'Learning review (memory suggestions)'],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center justify-between gap-2"
              >
                <span className="text-xs text-foreground">{label}</span>
                <select
                  className={SELECT_CLASS}
                  value={settings.thinking[key]}
                  onChange={(event) =>
                    onChange({
                      ...settings,
                      thinking: {
                        ...settings.thinking,
                        [key]: event.target.value as SideCallThinking,
                      },
                    })
                  }
                >
                  {SIDE_CALL_THINKING_LEVELS.map((level) => (
                    <option key={level} value={level}>
                      {level}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <label className="flex items-start gap-2 border-t border-border pt-3">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={settings.webFallbacks}
              onChange={(event) =>
                onChange({ ...settings, webFallbacks: event.target.checked })
              }
            />
            <span className="text-xs text-foreground">
              More web sources
              <span className="type-caption block text-muted-foreground">
                When Ollama&apos;s web search finds nothing, also ask Firecrawl
                and Tavily. They then see the search or the page address.
              </span>
            </span>
          </label>
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              className="h-7 px-3 text-xs"
              disabled={saving}
              onClick={() => void onSave()}
            >
              {saving ? 'Saving…' : 'Save models'}
            </Button>
          </div>
        </>
      ) : error ? null : (
        <ProfileSkeleton />
      )}
    </div>
  );
}

function SummaryModelSelect({
  pick: saved,
  cloud,
  onPick,
}: {
  pick: string;
  cloud: ModelList;
  onPick: (model: string) => void;
}) {
  // It may be saved under its other name (`glm-5.2:cloud`).
  const pick =
    cloud.models.find((model) => cloudModelId(model.id) === cloudModelId(saved))
      ?.id ?? saved;
  const offered =
    pick === '' || cloud.models.some((model) => model.id === pick);
  return (
    <>
      <select
        id="summary-model"
        className={`${SELECT_CLASS} w-full`}
        value={pick}
        onChange={(event) => onPick(event.target.value)}
      >
        <option value="">Same as the chat</option>
        {offered ? null : <option value={pick}>{pick}</option>}
        {cloud.models.map((model) => (
          <option key={model.id} value={model.id}>
            {model.id}
          </option>
        ))}
      </select>
      <span className="type-caption text-muted-foreground">
        {!offered && cloud.loaded
          ? `Ollama no longer offers ${pick}: the chat's model is used.`
          : (cloud.error ?? SUMMARY_HINT)}
      </span>
    </>
  );
}
