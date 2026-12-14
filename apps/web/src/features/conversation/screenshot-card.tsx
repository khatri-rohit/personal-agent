'use client';

import { useState } from 'react';

import { api } from '@/api/client';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { imageArtifact, type ToolCallRow } from './turn-timeline';

export function ScreenshotCard({
  row,
  threadId,
}: {
  row: ToolCallRow;
  threadId: string;
}) {
  const [open, setOpen] = useState(false);
  const artifact = imageArtifact(row);
  if (!artifact) return null;
  const src = api.url('threads.artifact', { id: threadId, name: artifact.name });
  const alt = 'Screenshot of the page that the agent took';

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open the screenshot"
        className="block max-w-full cursor-zoom-in rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          width={artifact.width}
          height={artifact.height}
          className="max-h-96 max-w-full rounded-lg border border-border/60 object-contain"
        />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="max-w-[calc(100%-2rem)] sm:max-w-5xl"
          aria-describedby="screenshot-description"
        >
          <DialogTitle className="sr-only">Screenshot</DialogTitle>
          <DialogDescription id="screenshot-description" className="sr-only">
            {alt}
          </DialogDescription>
          <img
            src={src}
            alt={alt}
            className="max-h-[85vh] w-full rounded-md object-contain"
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
