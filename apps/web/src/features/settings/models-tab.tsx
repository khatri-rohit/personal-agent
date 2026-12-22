'use client';

/** Providers, and which model does the side jobs. */

import {
  MODEL_SETTING_ROLES,
  SIDE_CALL_THINKING_LEVELS,
  cloudModelId,
  type ModelSettingRole,
  type ModelSettings,
  type SideCallThinking,
} from '@agent/agent-models';
import { ProviderSetup } from '@/features/models/provider-setup';
import { useModelList, type ModelList } from '@/features/models/providers';
import { Button } from '@/components/ui/button';
import { ProfileSkeleton } from './settings-dialog';

const MODEL_ROLE_LABELS: Record<ModelSettingRole, string> = {
  fast: 'Fast sub-agents',
  strong: 'Strong sub-agents',
  summary: 'Summaries',
};

const MODEL_ROLE_HINTS: Record<ModelSettingRole, string> = {
  fast: 'Explore sub-agents and other cheap side calls.',
  strong: 'Review and advisor sub-agents.',
  summary: 'Summaries when a thread compacts, and memory suggestions.',
};

const SELECT_CLASS =
  'h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground';

/** Settings → Models: the providers, and which model does which background job. */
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
          <p className="border-t border-border pt-3 text-xs text-muted-foreground">
            A thread&apos;s own model does every job, unless you pick another
            here. Applies to the next run.
          </p>
          <ul role="list" className="flex flex-col gap-2.5">
            {MODEL_SETTING_ROLES.map((role) => (
              <li key={role} className="flex flex-col gap-1">
                <label
                  htmlFor={`model-role-${role}`}
                  className="type-caption font-medium text-foreground"
                >
                  {MODEL_ROLE_LABELS[role]}
                </label>
                <RoleSelect
                  role={role}
                  pick={settings.roles[role]}
                  cloud={cloud}
                  onPick={(model) =>
                    onChange({
                      ...settings,
                      roles: { ...settings.roles, [role]: model },
                    })
                  }
                />
              </li>
            ))}
          </ul>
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

function RoleSelect({
  role,
  pick: saved,
  cloud,
  onPick,
}: {
  role: ModelSettingRole;
  pick: string;
  cloud: ModelList;
  onPick: (model: string) => void;
}) {
  // Sub-agents work through tools; a summary needs none.
  const choices = cloud.models.filter(
    (model) =>
      role === 'summary' || (model.capabilities?.includes('tools') ?? true),
  );
  // It may be saved under its other name (`glm-5.2:cloud`).
  const pick =
    choices.find((model) => cloudModelId(model.id) === cloudModelId(saved))
      ?.id ?? saved;
  const offered = pick === '' || choices.some((model) => model.id === pick);
  return (
    <>
      <select
        id={`model-role-${role}`}
        className={`${SELECT_CLASS} w-full`}
        value={pick}
        onChange={(event) => onPick(event.target.value)}
      >
        <option value="">Thread&apos;s model</option>
        {offered ? null : <option value={pick}>{pick}</option>}
        {choices.map((model) => (
          <option key={model.id} value={model.id}>
            {model.id}
          </option>
        ))}
      </select>
      <span className="type-caption text-muted-foreground">
        {!offered && cloud.loaded
          ? `Ollama no longer offers ${pick}: the thread's model is used.`
          : (cloud.error ?? MODEL_ROLE_HINTS[role])}
      </span>
    </>
  );
}
