/** The page's side of OCR: starts the worker, hands it pages, ends it. */
import type { PageText } from './aligned-text';
import type { OcrReply } from './ocr.worker';

export type Ocr = {
  /** The texts on a picture of a page. One page at a time. */
  read: (page: ImageBitmap) => Promise<PageText[]>;
  stop: () => void;
};

/** A worker with the OCR models. `signal` ends it, also in the middle of a page. */
export function startOcr(signal: AbortSignal): Ocr {
  const worker = new Worker(new URL('./ocr.worker.ts', import.meta.url), {
    type: 'module',
  });
  const read = (page: ImageBitmap) =>
    new Promise<PageText[]>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      const done = (settle: () => void) => {
        signal.removeEventListener('abort', onAbort);
        settle();
      };
      signal.addEventListener('abort', onAbort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<OcrReply>) =>
        done(() =>
          'texts' in data ? resolve(data.texts) : reject(new Error(data.error)),
        );
      worker.onerror = (event) =>
        done(() =>
          reject(new Error(event.message || 'The OCR worker did not start.')),
        );
      worker.postMessage(page, [page]);
    });
  return { read, stop: () => worker.terminate() };
}
