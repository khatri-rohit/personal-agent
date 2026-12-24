/** Straightens a page that lay crooked on the scanner: OCR and table rows need level lines. */

const SMALL_WIDTH = 500;
const MAX_TILT = 5;

function rotated(
  image: CanvasImageSource,
  width: number,
  height: number,
  scale: number,
  degrees: number,
) {
  const canvas = new OffscreenCanvas(
    Math.round(width * scale),
    Math.round(height * scale),
  );
  const context = canvas.getContext('2d', { willReadFrequently: scale < 1 });
  if (!context) throw new Error('This browser cannot draw a page for OCR.');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((degrees * Math.PI) / 180);
  context.scale(scale, scale);
  context.drawImage(image, -width / 2, -height / 2);
  return { canvas, context };
}

/** How sharply dark rows and light rows follow each other: the highest when the lines are level. */
export function levelness(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): number {
  const edge = Math.round(width * 0.12);
  let sum = 0;
  for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] ?? 0;
  const dark = (sum / (pixels.length / 4)) * 0.75;
  let score = 0;
  let before = 0;
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = edge; x < width - edge; x++)
      if ((pixels[(y * width + x) * 4] ?? 255) < dark) row += 1;
    if (y > 0) score += (row - before) ** 2;
    before = row;
  }
  return score;
}

export function straighten(image: ImageBitmap): OffscreenCanvas {
  const { width, height } = image;
  const small = Math.min(1, SMALL_WIDTH / width);
  const scoreAt = (degrees: number) => {
    const { canvas, context } = rotated(image, width, height, small, degrees);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    return levelness(data, canvas.width, canvas.height);
  };
  const best = (from: number, to: number, step: number, start: number) => {
    let found = { degrees: start, score: scoreAt(start) };
    for (let degrees = from; degrees <= to + step / 2; degrees += step) {
      const score = scoreAt(degrees);
      if (score > found.score) found = { degrees, score };
    }
    return found.degrees;
  };
  const rough = best(-MAX_TILT, MAX_TILT, 0.5, 0);
  return rotated(
    image,
    width,
    height,
    1,
    best(rough - 0.4, rough + 0.4, 0.1, rough),
  ).canvas;
}
