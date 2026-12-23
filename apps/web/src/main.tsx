import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import './app/global.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes, useParams } from 'react-router';

import { sameWorkspaceRoot, type ChosenFolders } from '@agent/agent-models';

import { api } from '@/api/client';
import ChatThreadPage from '@/app/chat-page';
import HomePage from '@/app/home-page';
import { Providers } from '@/components/shell/providers';
import { setWorkspaceRoot } from '@/features/threads/space-store';

/**
 * The command opens the page with the folder it was started in (`#folder=`; empty = Home).
 * Any page can link here, so only a folder the server already knows was chosen is opened.
 */
async function openFolderFromUrl(): Promise<void> {
  const raw = /^#folder=(.*)$/.exec(window.location.hash)?.[1];
  if (raw === undefined) return;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  if (raw === '') return setWorkspaceRoot(null);
  try {
    const wanted = decodeURIComponent(raw);
    const res = await api.request('workspace.list');
    if (!res.ok) return;
    const { roots } = (await res.json()) as ChosenFolders;
    const chosen = roots.find((root) => sameWorkspaceRoot(root, wanted));
    if (chosen) setWorkspaceRoot(chosen);
  } catch {
    // No server, or not a link the command made: the page opens where it was.
  }
}

/** `/chat/:threadId`, keyed so a thread switch mounts a fresh page (as Next did per route). */
function ChatRoute() {
  const { threadId = '' } = useParams();
  return <ChatThreadPage key={threadId} threadId={threadId} />;
}

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root');

await openFolderFromUrl();

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <Providers>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/chat/:threadId" element={<ChatRoute />} />
          <Route path="*" element={<p className="p-8 text-sm text-muted-foreground">This page could not be found.</p>} />
        </Routes>
      </Providers>
    </BrowserRouter>
  </StrictMode>,
);
