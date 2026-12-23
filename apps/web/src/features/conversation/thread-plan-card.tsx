'use client';

import { memo, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleSlash,
  LoaderCircle,
} from 'lucide-react';
import {
  planOpenTodos,
  planScopedTodos,
  type PlanTodo,
  type ThreadPlan,
} from '@agent/agent-models';
import {
  currentStepAnnouncement,
  foldedLabel,
  foldSteps,
  planProgress,
  type TurnPlan,
} from './plan-view';
import { TrailSection } from './trail-line';
import { cn } from '@/lib/utils';

/** `waiting`: the run is paused on a question or an approval. */
export type PlanRunState = 'working' | 'waiting' | 'settled';

/**
 * The agent's plan at the live edge of the turn: the goal, then one row per
 * step. It is part of the transcript, so it scrolls with it and never covers
 * the composer. A plan watched to its end stays open (closing it would move
 * the answer being read); a finished plan loaded later is one line.
 */
export const PlanCard = memo(function PlanCard({
  plan,
  title,
  touched,
  currentId,
  runState,
}: TurnPlan & { runState: PlanRunState }) {
  const live = runState !== 'settled';
  // A plan that this run did not touch may be about something else: one closed line.
  const followed = live && touched;
  const [seenLive, setSeenLive] = useState(followed);
  if (followed && !seenLive) setSeenLive(true);
  const [chosenOpen, setChosenOpen] = useState<boolean | null>(null);
  const [full, setFull] = useState(false);
  const open =
    chosenOpen ?? (seenLive || (touched && planOpenTodos(plan).length > 0));

  const rootRef = useRef<HTMLElement>(null);
  const clipped = useClippedText(rootRef);
  const bodyId = useId();

  const { earlier, shown, later } = full
    ? { earlier: [], shown: plan.todos, later: [] }
    : foldSteps(plan.todos);
  const hasMore =
    clipped || earlier.length > 0 || later.length > 0 || hasNotes(plan);

  return (
    <section
      ref={rootRef}
      aria-label="Plan"
      className="type-ui min-w-0 rounded-lg border border-border px-3 py-2"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setChosenOpen(!open)}
        className="flex w-full min-w-0 items-start gap-3 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <span
          data-clip
          className={cn(
            'min-w-0 flex-1 break-words font-medium text-foreground',
            !full && 'line-clamp-2',
          )}
        >
          {title}
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {planProgress(plan)}
        </span>
        <ChevronDown
          aria-hidden
          className={cn(
            'mt-0.5 size-3.5 shrink-0 text-muted-foreground',
            open && 'rotate-180',
          )}
        />
      </button>

      <div id={bodyId} hidden={!open} className="pt-1.5">
        {plan.todos.length > 0 ? (
          <>
            <ScopeLine plan={plan} />
            {earlier.length > 0 ? (
              <FoldedSteps label={foldedLabel(earlier, 'earlier')} />
            ) : null}
            <StepList
              plan={plan}
              steps={shown}
              currentId={currentId}
              runState={runState}
              full={full}
            />
            {later.length > 0 ? (
              <FoldedSteps label={foldedLabel(later, 'later')} />
            ) : null}
          </>
        ) : null}
        {full ? <PlanNotes plan={plan} /> : null}
        {hasMore || full ? (
          <button
            type="button"
            aria-expanded={full}
            onClick={() => setFull(!full)}
            className="type-caption mt-1 rounded-sm text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {full ? 'Show less' : 'Show full plan'}
          </button>
        ) : null}
      </div>

      <span role="status" className="sr-only">
        {followed ? currentStepAnnouncement(plan, currentId) : ''}
      </span>
    </section>
  );
});

/** True while any `data-clip` text inside is cut off at the current width. */
function useClippedText(rootRef: React.RefObject<HTMLElement | null>): boolean {
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () =>
      setClipped(
        [...root.querySelectorAll('[data-clip]')].some(
          (el) => el.scrollHeight > el.clientHeight + 1,
        ),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  });
  return clipped;
}

function ScopeLine({ plan }: { plan: ThreadPlan }) {
  if (!planScopedTodos(plan)) return null;
  return (
    <p className="type-caption pb-1 text-muted-foreground">
      This request: {plan.scope?.label.trim() || 'selected steps'}
    </p>
  );
}

function FoldedSteps({ label }: { label: string }) {
  return (
    <p className="type-caption py-0.5 pl-6 text-muted-foreground">{label}</p>
  );
}

function StepList({
  plan,
  steps,
  currentId,
  runState,
  full,
}: {
  plan: ThreadPlan;
  steps: PlanTodo[];
  currentId: string | undefined;
  runState: PlanRunState;
  full: boolean;
}) {
  const scoped = planScopedTodos(plan);
  const inScope = scoped && new Set(scoped.map((todo) => todo.id));
  return (
    <ul>
      {steps.map((todo) => {
        // Nobody works on a step that an earlier turn left in progress.
        const state = todo.id === currentId ? runState : 'settled';
        const current = todo.id === currentId;
        const unfinished = todo.status === 'in_progress' && state === 'settled';
        const outOfScope = inScope !== null && !inScope.has(todo.id);
        return (
          <li
            key={todo.id}
            aria-current={current ? 'step' : undefined}
            className="flex items-start gap-2 py-0.5"
          >
            <TodoMark status={todo.status} runState={state} />
            <span
              data-clip
              className={cn(
                'min-w-0 flex-1 break-words',
                current ? 'text-foreground' : 'text-muted-foreground',
                outOfScope && 'text-subtle-foreground',
                // On a narrow window the text being written above must stay in view.
                !full && (current ? 'line-clamp-2' : 'line-clamp-1'),
              )}
            >
              <span className="sr-only">
                {current ? 'Current step' : STATUS_TEXT[todo.status]}
                {outOfScope ? ', not in this request' : ''}:{' '}
              </span>
              {todo.content}
              {unfinished ? (
                <span className="text-muted-foreground"> · not finished</span>
              ) : null}
              {todo.status === 'dropped' ? ` · ${todo.reason}` : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const STATUS_TEXT: Record<PlanTodo['status'], string> = {
  completed: 'Done',
  in_progress: 'Started',
  pending: 'To do',
  dropped: 'Dropped',
};

/** Each status has its own shape, so the list reads without colour or motion. */
function TodoMark({
  status,
  runState,
}: {
  status: PlanTodo['status'];
  runState: PlanRunState;
}) {
  const className = 'mt-0.5 size-4 shrink-0';
  if (status === 'completed') {
    return (
      <CircleCheck
        aria-hidden
        className={cn(className, 'text-muted-foreground')}
      />
    );
  }
  if (status === 'dropped') {
    return (
      <CircleSlash
        aria-hidden
        className={cn(className, 'text-subtle-foreground')}
      />
    );
  }
  if (status === 'pending') {
    return (
      <CircleDashed
        aria-hidden
        className={cn(className, 'text-subtle-foreground')}
      />
    );
  }
  if (runState === 'working') {
    return (
      <LoaderCircle
        aria-hidden
        className={cn(className, 'text-foreground motion-safe:animate-spin')}
      />
    );
  }
  return <CircleDot aria-hidden className={cn(className, 'text-foreground')} />;
}

function hasNotes(plan: ThreadPlan): boolean {
  return (
    plan.decisions.length > 0 ||
    plan.notes.length > 0 ||
    Boolean(plan.final?.trim())
  );
}

const NOTE_TEXT =
  'type-ui break-words leading-relaxed text-[var(--reading-foreground)]';

/** What the plan records besides its steps: decisions, and the final text or the journal. */
function PlanNotes({ plan }: { plan: ThreadPlan }) {
  return (
    <>
      {plan.decisions.length > 0 ? (
        <TrailSection title="Decisions">
          <ul className="space-y-0.5">
            {plan.decisions.map((decision) => (
              <li key={decision.id} className={NOTE_TEXT}>
                {decision.text}
              </li>
            ))}
          </ul>
        </TrailSection>
      ) : null}
      {plan.final?.trim() ? (
        <TrailSection title="Final plan">
          <p className={cn(NOTE_TEXT, 'whitespace-pre-wrap')}>{plan.final}</p>
        </TrailSection>
      ) : plan.notes.length > 0 ? (
        <TrailSection title="Journal">
          <ul className="space-y-0.5">
            {plan.notes.slice(-6).map((note) => (
              <li key={note.id} className={NOTE_TEXT}>
                <span className="text-subtle-foreground">{note.kind}: </span>
                {note.text}
              </li>
            ))}
          </ul>
        </TrailSection>
      ) : null}
    </>
  );
}
