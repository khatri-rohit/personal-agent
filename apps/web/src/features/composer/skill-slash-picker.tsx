'use client';

import { useEffect, useMemo, useRef } from 'react';
import { skillRowKey, type SkillCatalogItem } from '@/api/skills-client';
import { cn } from '@/lib/utils';
import { promptTokenParts } from './composer-tokens';
import { SkillRow, SkillRowContent } from './skill-row';

/**
 * Text flow rendered behind the composer textarea so `/skill` and `@path`
 * tokens use `.prompt-token` while the textarea's own text is transparent.
 * Must keep the textarea's exact box classes or highlights drift; trailing
 * "\n" keeps the last line's height in sync.
 */
export function SkillHighlightMirror({
  value,
  mirrorRef,
}: {
  value: string;
  mirrorRef: React.RefObject<HTMLDivElement | null>;
}) {
  const parts = useMemo(() => promptTokenParts(value), [value]);

  return (
    <div
      ref={mirrorRef}
      aria-hidden
      // `scrollbar-gutter: stable` reserves the same width the textarea's
      // scrollbar takes, so both wrap at the same column.
      className="type-composer pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-1 py-2 text-foreground scrollbar-gutter-stable"
    >
      {parts.map((part, index) =>
        part.token ? (
          // Highlight must not change glyph metrics: padding or weight
          // desyncs the caret from this overlay.
          <span key={index} className="prompt-token">
            {part.text}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
      {'\n'}
    </div>
  );
}

export function filterSkillCatalog(
  skills: SkillCatalogItem[],
  query: string,
): SkillCatalogItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return skills;
  return skills.filter(
    (skill) =>
      skill.name.toLowerCase().includes(needle) ||
      skill.description.toLowerCase().includes(needle),
  );
}

export function SkillSlashPicker({
  skills,
  query,
  activeIndex,
  onActiveIndexChange,
  selectedNames,
  onPick,
}: {
  skills: SkillCatalogItem[];
  query: string;
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  selectedNames: Set<string>;
  onPick: (skill: SkillCatalogItem) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const filtered = useMemo(
    () => filterSkillCatalog(skills, query),
    [skills, query],
  );

  useEffect(() => {
    const node = listRef.current?.querySelector('[data-active="true"]');
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, filtered.length]);

  return (
    <div
      className="absolute inset-x-0 bottom-full z-40 mb-2 overflow-hidden rounded-lg bg-popover shadow-[0_8px_32px_oklch(0_0_0/0.35)] ring-1 ring-border/50"
      role="listbox"
      aria-label="Load a skill"
    >
      <div ref={listRef} className="max-h-[16.25rem] overflow-y-auto py-1">
        {filtered.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            No matching skills
          </p>
        ) : (
          filtered.map((skill, index) => {
            const active = index === activeIndex;
            const already = selectedNames.has(skill.name.toLowerCase());
            const needle = query.trim().toLowerCase();
            const hit = needle ? skill.name.toLowerCase().indexOf(needle) : -1;
            return (
              <SkillRow key={skillRowKey(skill)} skill={skill}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-active={active ? 'true' : 'false'}
                  disabled={already}
                  className={cn(
                    'flex w-full px-3 py-2 text-left text-sm',
                    active && 'bg-accent/80',
                    already && 'opacity-50',
                  )}
                  onMouseEnter={() => onActiveIndexChange(index)}
                  onClick={() => {
                    if (!already) onPick(skill);
                  }}
                >
                  <SkillRowContent
                    skill={skill}
                    name={
                      hit >= 0 ? (
                        <>
                          {skill.name.slice(0, hit)}
                          <span className="text-primary">
                            {skill.name.slice(hit, hit + needle.length)}
                          </span>
                          {skill.name.slice(hit + needle.length)}
                        </>
                      ) : (
                        skill.name
                      )
                    }
                    badge={
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {already
                          ? 'Added'
                          : skill.source === 'user'
                            ? 'Yours'
                            : skill.source === 'workspace'
                              ? 'Workspace'
                              : 'Built-in'}
                      </span>
                    }
                  />
                </button>
              </SkillRow>
            );
          })
        )}
      </div>
    </div>
  );
}
