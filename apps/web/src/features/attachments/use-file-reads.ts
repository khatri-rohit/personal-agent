/** The files the composer is reading now: their progress, their end, and how to stop them. */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { UploadDraft } from '@agent/agent-models';

import { readFile } from './read-file';

/** A file that is being turned into text. */
export type FileRead = { id: string; name: string; progress: string };

/** Reads attached files one after another. `onRead` gets each file, `onRefused` why one could not be read. */
export function useFileReads(on: {
  onRead: (upload: UploadDraft) => void;
  onRefused: (name: string, reason: string) => void;
}) {
  const [reading, setReading] = useState<FileRead[]>([]);
  const controllers = useRef(new Map<string, AbortController>());
  const last = useRef<Promise<void>>(Promise.resolve());
  const handlers = useRef(on);
  handlers.current = on;

  useEffect(() => {
    const live = controllers.current;
    return () => live.forEach((controller) => controller.abort());
  }, []);

  const readOne = useCallback(
    async (file: File, id: string, signal: AbortSignal) => {
      if (signal.aborted) return;
      const onProgress = (progress: string) =>
        setReading((now) =>
          now.map((item) => (item.id === id ? { ...item, progress } : item)),
        );
      try {
        const result = await readFile(file, { signal, onProgress });
        if (result.ok)
          handlers.current.onRead({
            type: 'upload',
            id,
            name: file.name,
            source: result.source,
            text: result.text,
          });
        else handlers.current.onRefused(file.name, result.reason);
      } catch (error) {
        if (signal.aborted) return;
        console.error('reading an attached file failed:', error);
        handlers.current.onRefused(
          file.name,
          'It is damaged, or not what its name says.',
        );
      }
    },
    [],
  );

  const read = useCallback(
    (files: File[]) => {
      for (const file of files) {
        const id = crypto.randomUUID();
        const controller = new AbortController();
        controllers.current.set(id, controller);
        setReading((now) => [
          ...now,
          { id, name: file.name, progress: 'Reading' },
        ]);
        last.current = last.current
          .then(() => readOne(file, id, controller.signal))
          .finally(() => {
            controllers.current.delete(id);
            setReading((now) => now.filter((item) => item.id !== id));
          });
      }
    },
    [readOne],
  );

  const cancel = useCallback((id: string) => {
    controllers.current.get(id)?.abort();
    setReading((now) => now.filter((item) => item.id !== id));
  }, []);

  return { reading, read, cancel };
}
