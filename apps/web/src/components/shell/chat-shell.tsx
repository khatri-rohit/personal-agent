'use client';

import { useEffect, useRef, useState } from 'react';
import type { ImperativePanelHandle } from 'react-resizable-panels';
import { Sidebar } from '../../features/threads/sidebar';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable';
import { cn } from '../../lib/utils';
import { getComposerFocus } from '../../features/composer/composer-focus';
import { getChoiceHandle } from '../../features/conversation/choice-focus';
import {
  RecentThreadsSwitcher,
  isTypeToFocusKey,
} from '../../features/threads/recent-threads-switcher';

function TypeToFocusListener() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTypeToFocusKey(e)) return;
      // Don't steal keystrokes from any focused editable surface (sidebar
      // search, model picker filter, edit textarea, recent-threads switcher).
      const active = document.activeElement;
      const tag = (active?.tagName ?? '').toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        (active as HTMLElement)?.isContentEditable
      ) {
        return;
      }
      // An open question takes typed text into its note: the paused agent is
      // waiting on that answer, not on a new message.
      const choice = getChoiceHandle();
      if (choice) {
        e.preventDefault();
        // Digits pick options (1 = first); everything else is note text.
        const index = Number(e.key) - 1;
        if (/^[1-9]$/.test(e.key) && choice.toggleOption(index)) return;
        choice.addNote(e.key);
        return;
      }
      const composer = getComposerFocus();
      if (!composer || composer.isLocked()) return;
      e.preventDefault();
      composer.insertText(e.key);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return null;
}

export function ChatShell({
  header,
  children,
  footer,
  rail,
  layout = 'thread',
}: {
  header?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** Read-only session rail; rendered as a third panel when provided. */
  rail?: React.ReactNode;
  layout?: 'thread' | 'home';
}) {
  const isHome = layout === 'home';
  const sidebarRef = useRef<ImperativePanelHandle>(null);
  const railRef = useRef<ImperativePanelHandle>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(true);

  // Cmd/Ctrl+J toggles the rail. Default collapsed; the panel's own
  // collapse/expand keeps the state, so the shortcut and the handle agree.
  useEffect(() => {
    if (!rail) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key !== 'j') return;
      e.preventDefault();
      setRailCollapsed((collapsed) => {
        if (collapsed) railRef.current?.expand();
        else railRef.current?.collapse();
        return !collapsed;
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [rail]);

  // Sync collapsed state from the restored panel size on mount. The library
  // fires onCollapse/onExpand after mount, but onResize gives us the actual
  // size on every layout change including the initial restore — so we
  // converge to the correct state even if onCollapse is delayed.
  const COLLAPSED_SIZE = 4;

  return (
    <div className="flex min-h-[100dvh] h-[100dvh] w-full bg-background">
      <ResizablePanelGroup
        direction="horizontal"
        autoSaveId="agent-sidebar"
        className="min-h-0 min-w-0 flex-1"
      >
        <ResizablePanel
          ref={sidebarRef}
          id="sidebar"
          order={1}
          defaultSize={14}
          minSize={14}
          maxSize={30}
          collapsible
          collapsedSize={COLLAPSED_SIZE}
          onCollapse={() => setSidebarCollapsed(true)}
          onExpand={() => setSidebarCollapsed(false)}
          onResize={(size) => {
            if (size <= COLLAPSED_SIZE && !sidebarCollapsed) {
              setSidebarCollapsed(true);
            } else if (size > COLLAPSED_SIZE && sidebarCollapsed) {
              setSidebarCollapsed(false);
            }
          }}
          className="flex min-h-0 flex-col bg-sidebar"
        >
          <Sidebar
            collapsed={sidebarCollapsed}
            onCollapse={() => sidebarRef.current?.collapse()}
            onExpand={() => sidebarRef.current?.expand()}
          />
        </ResizablePanel>
        <ResizableHandle
          disabled={sidebarCollapsed}
          tabIndex={sidebarCollapsed ? -1 : 0}
          className={cn(sidebarCollapsed && 'pointer-events-none opacity-0')}
        />
        <ResizablePanel id="main" order={2} minSize={40} defaultSize={rail ? 60 : 80}>
          <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
            {header}
            <main
              className={cn(
                'flex min-h-0 flex-1 flex-col',
                isHome && 'items-center justify-center px-6',
              )}
            >
              {children}
            </main>
            {footer}
          </div>
        </ResizablePanel>
        {rail ? (
          <>
            <ResizableHandle
              disabled={railCollapsed}
              tabIndex={railCollapsed ? -1 : 0}
              className={cn(railCollapsed && 'pointer-events-none opacity-0')}
            />
            <ResizablePanel
              ref={railRef}
              id="rail"
              order={3}
              defaultSize={20}
              minSize={14}
              maxSize={40}
              collapsible
              collapsedSize={0}
              onCollapse={() => setRailCollapsed(true)}
              onExpand={() => setRailCollapsed(false)}
              className="flex min-h-0 flex-col bg-sidebar"
            >
              {rail}
            </ResizablePanel>
          </>
        ) : null}
      </ResizablePanelGroup>
      <RecentThreadsSwitcher />
      <TypeToFocusListener />
    </div>
  );
}
