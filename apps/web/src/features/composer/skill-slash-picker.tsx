'use client';

import { useEffect, useMemo, useRef } from 'react';
import { skillRowKey, type SkillCatalogItem } from '@/api/skills-client';
import { cn } from '@/lib/utils';
import { mentionTokenSpans } from './composer-tokens';
import { SkillRow, SkillRowContent } from './skill-row';

export function skillQueryAtCaret(
  value: string,
  caret: number,
): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const match = /(?:^|\s)(\/[a-zA-Z0-9_-]*)$/.exec(before);
  if (!match) return null;
  const token = match[1];
  return { start: before.length - token.length, query: token.slice(1) };
}

const SKILL_TOKEN_RE = /(?:^|\s)\/([a-zA-Z0-9_-]+)/g;

/** All `/name` tokens in the text, deduped case-insensitively, in order. */
export function skillTokensInText(value: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of value.matchAll(SKILL_TOKEN_RE)) {
    const key = match[1].toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(match[1]);
  }
  return out;
}

/** Replace the `/query` span at the caret with `/name `; caret lands after the space. */
export function completeSkillToken(
  value: string,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const found = skillQueryAtCaret(value, caret);
  if (!found) return { text: value, caret };
  const token = `/${name} `;
  return {
    text: `${value.slice(0, found.start)}${token}${value.slice(caret)}`,
    caret: found.start + token.length,
  };
}

/**
 * Text flow rendered behind the composer textarea so `/skill` and `@path`
 * tokens show in accent color while the textarea's own text is transparent.
 * Must keep the textarea's exact box classes or highlights drift; trailing
 * "\n" keeps the last line's height in sync.
 */
export function SkillHighlightMirror({
  value,
  knownNames,
  knownMentions,
  mirrorRef,
}: {
  value: string;
  knownNames: Set<string>;
  knownMentions?: ReadonlySet<string>;
  mirrorRef: React.RefObject<HTMLDivElement | null>;
}) {
  const parts = useMemo(() => {
    const marks: { start: number; end: number; known: boolean }[] = [];
    for (const match of value.matchAll(SKILL_TOKEN_RE)) {
      const name = match[1];
      if (!name) continue;
      const raw = `/${name}`;
      const end = (match.index ?? 0) + match[0].length;
      marks.push({
        start: end - raw.length,
        end,
        known: knownNames.has(name.toLowerCase()),
      });
    }
    for (const span of mentionTokenSpans(value)) {
      marks.push({
        start: span.start,
        end: span.end,
        known: knownMentions?.has(span.body) === true,
      });
    }
    marks.sort((a, b) => a.start - b.start);
    const out: { text: string; known: boolean }[] = [];
    let last = 0;
    for (const mark of marks) {
      if (mark.start < last) continue;
      if (mark.start > last) {
        out.push({ text: value.slice(last, mark.start), known: false });
      }
      out.push({
        text: value.slice(mark.start, mark.end),
        known: mark.known,
      });
      last = mark.end;
    }
    if (last < value.length) {
      out.push({ text: value.slice(last), known: false });
    }
    return out;
  }, [value, knownNames, knownMentions]);

  return (
    <div
      ref={mirrorRef}
      aria-hidden
      // `scrollbar-gutter: stable` reserves the same width the textarea's
      // scrollbar takes, so both wrap at the same column.
      className="type-composer pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-1 py-2 text-foreground scrollbar-gutter-stable"
    >
      {parts.map((part, index) =>
        part.known ? (
          // Color only — any weight/size change here alters glyph widths and
          // desyncs the mirror from the textarea's caret positions.
          <span key={index} className="text-(--link)">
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
