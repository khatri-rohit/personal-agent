/**
 * Reads the text on a picture of a page, off the page's own thread. It uses
 * the ONNX runtime files of the voice detector (`modelFiles` in vite.config.mts).
 */
import * as ort from 'onnxruntime-web';
import { PaddleOcrService } from 'ppu-paddle-ocr/web';

import type { PageText } from './aligned-text';
import { straighten } from './straighten';

export type OcrReply = { texts: PageText[] } | { error: string };

ort.env.wasm.wasmPaths = '/voice/';
ort.env.wasm.numThreads = 1;

let ready: Promise<PaddleOcrService> | undefined;

async function start(): Promise<PaddleOcrService> {
  const service = new PaddleOcrService({
    model: {
      detection: '/ocr/PP-OCRv6_tiny_det.ort',
      recognition: '/ocr/PP-OCRv6_tiny_rec.ort',
      charactersDictionary: '/ocr/ppocrv6_tiny_dict.txt',
    },
    session: { executionProviders: ['wasm'] },
  });
  await service.initialize();
  return service;
}

async function read(image: ImageBitmap): Promise<PageText[]> {
  const service = await (ready ??= start());
  const page = straighten(image);
  image.close();
  const { results } = await service.recognize(page, { flatten: true });
  return results.map(({ text, box }) => ({ text, ...box }));
}

self.onmessage = (event: MessageEvent<ImageBitmap>) => {
  read(event.data).then(
    (texts) => self.postMessage({ texts } satisfies OcrReply),
    (error: unknown) =>
      self.postMessage({ error: String(error) } satisfies OcrReply),
  );
};
