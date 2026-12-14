/**
 * A file a tool call stored for the user. The chat shows it with the call's
 * result; the bytes stay in the file.
 */
export type ToolArtifact = {
  /** The file name in the thread's artifact folder: `<sha256>.<ext>`. */
  name: string;
  kind: 'image';
  mime: string;
  bytes: number;
  width?: number;
  height?: number;
};

/** The file name of an artifact: 64 hex characters, a dot, and a short extension. */
export const ARTIFACT_NAME = /^[0-9a-f]{64}\.[a-z0-9]{2,5}$/;

/** True when `name` is a file name of an artifact, so it cannot name a path. */
export function isArtifactName(name: string): boolean {
  return ARTIFACT_NAME.test(name);
}

/** The MIME type of a data URL, or null when it is not one. */
export function dataUrlMime(dataUrl: string): string | null {
  const match = /^data:([^;,]+)(?:;[^,]*)?,/.exec(dataUrl);
  if (!match) return null;
  return match[1] ?? null;
}

/** The extension a file of this MIME type gets. */
export function artifactExtension(mime: string): string | null {
  const known: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
  };
  return known[mime] ?? null;
}

/** The file a tool stored, or null when the disk row is not an artifact. */
export function parseToolArtifact(raw: unknown): ToolArtifact | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!('kind' in raw) || raw.kind !== 'image') return null;
  if (
    !('name' in raw) ||
    typeof raw.name !== 'string' ||
    !isArtifactName(raw.name)
  ) {
    return null;
  }
  const mime = artifactMime(raw.name);
  if (!mime || !('mime' in raw) || raw.mime !== mime) return null;
  if (
    !('bytes' in raw) ||
    typeof raw.bytes !== 'number' ||
    !Number.isInteger(raw.bytes) ||
    raw.bytes <= 0
  ) {
    return null;
  }
  const width = 'width' in raw ? raw.width : undefined;
  const height = 'height' in raw ? raw.height : undefined;
  const size =
    typeof width === 'number' &&
    Number.isInteger(width) &&
    width > 0 &&
    typeof height === 'number' &&
    Number.isInteger(height) &&
    height > 0
      ? { width, height }
      : {};
  return { name: raw.name, kind: 'image', mime, bytes: raw.bytes, ...size };
}

/** The MIME type of an artifact file, from its extension. */
export function artifactMime(name: string): string | null {
  const known: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
  };
  return known[name.slice(name.lastIndexOf('.') + 1)] ?? null;
}

/** The size of a PNG, JPEG or WebP image from its first bytes, or null. */
export function imageSize(
  bytes: Uint8Array,
): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length >= 30 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let at = 2; at + 9 < bytes.length;) {
      if (bytes[at] !== 0xff) return null;
      const marker = bytes[at + 1];
      const length = (bytes[at + 2] << 8) | bytes[at + 3];
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        return {
          width: view.getUint16(at + 7),
          height: view.getUint16(at + 5),
        };
      }
      at += 2 + length;
    }
    return null;
  }
  if (
    bytes.length >= 30 &&
    view.getUint32(0) === 0x52494646 &&
    view.getUint32(8) === 0x57454250
  ) {
    if (
      bytes[12] === 0x56 &&
      bytes[13] === 0x50 &&
      bytes[14] === 0x38 &&
      bytes[15] === 0x20
    ) {
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    }
  }
  return null;
}
