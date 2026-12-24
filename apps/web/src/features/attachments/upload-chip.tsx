/** The chips for attached files: one that is ready or sent, and one that is still being read. */
'use client';

import { useState } from 'react';
import { FileText, Loader2, ScanText, X } from 'lucide-react';
import {
  pageList,
  type UploadAttachment,
  type UploadDraft,
} from '@agent/agent-models';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

import type { FileRead } from './use-file-reads';

const CHIP =
  'inline-flex max-w-[20rem] items-center gap-1.5 rounded-md bg-muted/80 py-1 pl-2 pr-1.5 text-xs text-foreground/90 ring-1 ring-border/50';

function scanNote(upload: UploadDraft | UploadAttachment): string | null {
  const { source } = upload;
  if (source.kind !== 'pdf' || source.ocrPages.length === 0) return null;
  const pages =
    source.ocrPages.length === source.pages
      ? 'This PDF is a scan.'
      : `Page${source.ocrPages.length > 1 ? 's' : ''} ${pageList(source.ocrPages)} ${source.ocrPages.length > 1 ? 'are scans' : 'is a scan'}.`;
  return `${pages} Words and numbers read from it can be wrong.`;
}

function facts(upload: UploadDraft | UploadAttachment): string {
  const { source } = upload;
  const pages =
    source.kind === 'pdf'
      ? `${source.pages} page${source.pages === 1 ? '' : 's'}`
      : '';
  return [pages, scanNote(upload) ? 'scan: check numbers' : '']
    .filter(Boolean)
    .join(', ');
}

function RemoveButton({
  name,
  onRemove,
}: {
  name: string;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
      aria-label={`Remove ${name}`}
      onClick={onRemove}
    >
      <X className="size-3" aria-hidden />
    </button>
  );
}

/** An attached file. Before it is sent, a click shows the text the agent will get. */
export function UploadChip({
  upload,
  onRemove,
}: {
  upload: UploadDraft | UploadAttachment;
  onRemove?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const note = scanNote(upload);
  const Icon = note ? ScanText : FileText;
  const detail = facts(upload);
  const text = 'text' in upload ? upload.text : null;
  const label = (
    <>
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate">{upload.name}</span>
      {detail ? (
        <span className="shrink-0 text-muted-foreground">{detail}</span>
      ) : null}
    </>
  );
  return (
    <span className={CHIP} title={note ?? upload.name}>
      {text === null ? (
        label
      ) : (
        <button
          type="button"
          className="inline-flex min-w-0 items-center gap-1.5 text-left hover:text-foreground"
          aria-label={`Show the text of ${upload.name}`}
          onClick={() => setOpen(true)}
        >
          {label}
        </button>
      )}
      {onRemove ? (
        <RemoveButton name={upload.name} onRemove={onRemove} />
      ) : null}
      {text !== null && open ? (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className="max-h-[85vh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle className="truncate pr-6">{upload.name}</DialogTitle>
              <DialogDescription>
                {note ?? 'This is the text the agent can read.'}
              </DialogDescription>
            </DialogHeader>
            <pre className="min-h-0 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs leading-relaxed">
              {text}
            </pre>
          </DialogContent>
        </Dialog>
      ) : null}
    </span>
  );
}

/** A file that is still being read. */
export function FileReadChip({
  read,
  onCancel,
}: {
  read: FileRead;
  onCancel: () => void;
}) {
  return (
    <span className={CHIP} role="status">
      <Loader2
        className="size-3.5 shrink-0 animate-spin text-muted-foreground"
        aria-hidden
      />
      <span className="min-w-0 truncate">{read.name}</span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {read.progress}
      </span>
      <RemoveButton name={read.name} onRemove={onCancel} />
    </span>
  );
}
