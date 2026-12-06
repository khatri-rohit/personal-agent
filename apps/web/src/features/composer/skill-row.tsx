'use client';

import { useState, type ReactElement, type ReactNode } from 'react';
import { BookMarked, Folder, User } from 'lucide-react';

import type { SkillCatalogItem } from '@/api/skills-client';
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from '@/components/ui/hover-card';
import { cn } from '@/lib/utils';

import { skillSummary } from './skill-summary';

function sourceLabel(skill: SkillCatalogItem): string {
  if (skill.source === 'user') return 'Yours';
  if (skill.source === 'workspace') return 'Workspace';
  return 'Built-in';
}

function SourceIcon({ skill }: { skill: SkillCatalogItem }) {
  const className = 'size-3.5 shrink-0 text-muted-foreground';
  if (skill.source === 'user') return <User className={className} />;
  if (skill.source === 'workspace') return <Folder className={className} />;
  return <BookMarked className={className} />;
}

/** Hover and focus both reveal the complete catalog description. */
export function SkillRow({
  skill,
  children,
}: {
  skill: SkillCatalogItem;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);

  return (
    <HoverCard open={open} onOpenChange={setOpen}>
      <HoverCardTrigger
        asChild
        onFocusCapture={() => setOpen(true)}
        onBlurCapture={(event) => {
          const next = event.relatedTarget;
          if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
            setOpen(false);
          }
        }}
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent>
        <div className="flex items-center gap-2">
          <SourceIcon skill={skill} />
          <p className="min-w-0 flex-1 truncate text-sm font-medium">
            {skill.name}
          </p>
          <span className="shrink-0 text-xs text-muted-foreground">
            {sourceLabel(skill)}
          </span>
        </div>
        <p className="mt-2 max-h-48 overflow-y-auto text-xs leading-5 whitespace-pre-wrap text-muted-foreground">
          {skill.description || 'No description'}
        </p>
      </HoverCardContent>
    </HoverCard>
  );
}

export function SkillRowContent({
  skill,
  name,
  badge,
  expanded = false,
  onToggleExpand,
  className,
}: {
  skill: SkillCatalogItem;
  name?: ReactNode;
  badge?: ReactNode;
  expanded?: boolean;
  onToggleExpand?: () => void;
  className?: string;
}) {
  const description = (
    <p
      className={cn(
        'type-ui mt-0.5 leading-4 text-muted-foreground',
        expanded ? 'whitespace-pre-wrap' : 'truncate',
      )}
    >
      {expanded
        ? skill.description || 'No description'
        : skillSummary(skill.description)}
    </p>
  );

  return (
    <div className={cn('min-w-0 flex-1', className)}>
      <div className="flex min-w-0 items-center gap-2">
        <SourceIcon skill={skill} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {name ?? skill.name}
        </span>
        {badge}
      </div>
      {onToggleExpand ? (
        <button
          type="button"
          onClick={onToggleExpand}
          className="block w-full text-left"
          aria-expanded={expanded}
        >
          {description}
        </button>
      ) : (
        description
      )}
    </div>
  );
}
